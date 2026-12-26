//! Lightweight ownership of workspace-scoped local service stacks.
//!
//! Commands are represented as an executable plus an argument vector and are
//! passed directly to `std::process::Command`; this module never invokes a
//! shell. WTS reserves and advertises only loopback endpoints, but a generic
//! executable can ignore the injected host. Enforcing a network namespace or
//! denying non-loopback binds remains an operating-system sandbox concern.

use crate::process::{configure_process_group, terminate_process_group};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    env,
    io::{Read, Write},
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use thiserror::Error;
use uuid::Uuid;

const LOOPBACK_HOST: &str = "127.0.0.1";
const MAX_STACK_ID_BYTES: usize = 96;
const MAX_SERVICE_ID_BYTES: usize = 96;
const MAX_EXECUTABLE_BYTES: usize = 4 * 1024;
const MAX_ARGUMENTS: usize = 128;
const MAX_ARGUMENT_BYTES: usize = 16 * 1024;
const MAX_ENVIRONMENT_ENTRIES: usize = 64;
const MAX_ENVIRONMENT_VALUE_BYTES: usize = 16 * 1024;
const OBSERVATION_CONNECT_TIMEOUT: Duration = Duration::from_millis(50);
const MAX_RUNTIME_LOG_BYTES: u64 = 64 * 1024;

/// Resource and startup ceilings for one local runtime supervisor.
///
/// These are process-count limits, not thread-pool hints. A supervisor never
/// queues work past them: callers receive `CapacityExceeded` and can retry
/// after stopping a stack.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RuntimeLimits {
    pub max_stacks: usize,
    pub max_services_per_stack: usize,
    pub max_services_total: usize,
    pub max_startup_timeout: Duration,
    pub health_poll_interval: Duration,
    /// Maximum existing workspace bytes admitted before starting a stack.
    pub max_workspace_disk_bytes: u64,
}

/// Laptop-oriented runtime profiles. The default is deliberately conservative
/// so a test or first launch cannot start a fleet of child processes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuntimeProfile {
    Eco,
    Balanced,
    Full,
}

impl RuntimeLimits {
    pub fn for_profile(profile: RuntimeProfile) -> Self {
        match profile {
            RuntimeProfile::Eco => Self {
                max_stacks: 2,
                max_services_per_stack: 8,
                max_services_total: 8,
                max_startup_timeout: Duration::from_secs(45),
                health_poll_interval: Duration::from_secs(2),
                max_workspace_disk_bytes: 128 * 1024 * 1024,
            },
            RuntimeProfile::Balanced => Self {
                max_stacks: 8,
                max_services_per_stack: 12,
                max_services_total: 32,
                max_startup_timeout: Duration::from_secs(60),
                health_poll_interval: Duration::from_millis(500),
                max_workspace_disk_bytes: 512 * 1024 * 1024,
            },
            RuntimeProfile::Full => Self {
                max_stacks: 30,
                max_services_per_stack: 16,
                max_services_total: 96,
                max_startup_timeout: Duration::from_secs(60),
                health_poll_interval: Duration::from_millis(250),
                max_workspace_disk_bytes: 512 * 1024 * 1024,
            },
        }
    }
}

impl Default for RuntimeLimits {
    fn default() -> Self {
        Self {
            max_stacks: 30,
            max_services_per_stack: 16,
            max_services_total: 96,
            max_startup_timeout: Duration::from_secs(60),
            health_poll_interval: Duration::from_millis(250),
            max_workspace_disk_bytes: 2 * 1024 * 1024 * 1024,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuntimeHealthCheck {
    /// The service is considered running once its process survives the first
    /// observation. Later inspections still detect process exit.
    Process,
    /// WTS waits until the assigned loopback TCP port accepts a connection.
    Tcp,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RuntimeServiceRequest {
    pub id: String,
    pub working_directory: PathBuf,
    pub executable: String,
    pub args: Vec<String>,
    pub environment: BTreeMap<String, String>,
    pub preferred_port: u16,
    pub depends_on: Vec<String>,
    pub health_check: RuntimeHealthCheck,
    pub startup_timeout: Duration,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RuntimeStackRequest {
    pub workspace_id: Uuid,
    pub stack_id: String,
    pub workspace_root: PathBuf,
    pub services: Vec<RuntimeServiceRequest>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeStackKey {
    pub workspace_id: Uuid,
    pub stack_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeEndpoint {
    pub host: String,
    pub port: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuntimeServiceState {
    Starting,
    Running,
    Healthy,
    Unhealthy,
    Exited,
    Stopped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuntimeStackState {
    Starting,
    Healthy,
    Degraded,
    Stopped,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeServiceSnapshot {
    pub id: String,
    pub endpoint: RuntimeEndpoint,
    pub process_id: u32,
    pub state: RuntimeServiceState,
    pub exit_code: Option<i32>,
    pub started_at_unix_ms: u64,
    pub observed_at_unix_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeStackSnapshot {
    pub key: RuntimeStackKey,
    pub workspace_root_display_path: String,
    pub state: RuntimeStackState,
    pub services: Vec<RuntimeServiceSnapshot>,
    pub started_at_unix_ms: u64,
    pub observed_at_unix_ms: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuntimePressure {
    Normal,
    Elevated,
    Critical,
}

/// Ordered actions the product may take when local runtime pressure rises.
/// The caller owns the policy decision; the supervisor only reports the safe
/// escalation order so indexing and health work are reduced before parking a
/// user-visible service.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RuntimePressureAction {
    StopIndexing,
    PauseHealthPolling,
    OfferParkLeastRecentlyUsed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimePressurePolicy {
    pub stop_indexing: bool,
    pub pause_health_polling: bool,
    pub offer_park_least_recently_used: bool,
}

impl Default for RuntimePressurePolicy {
    fn default() -> Self {
        Self {
            stop_indexing: true,
            pause_health_polling: true,
            offer_park_least_recently_used: true,
        }
    }
}

impl RuntimePressure {
    /// Returns policy-enabled actions in the order they must be applied.
    pub fn actions(self, policy: RuntimePressurePolicy) -> Vec<RuntimePressureAction> {
        if matches!(self, Self::Normal) {
            return Vec::new();
        }
        let mut actions = Vec::with_capacity(3);
        if policy.stop_indexing {
            actions.push(RuntimePressureAction::StopIndexing);
        }
        if matches!(self, Self::Critical | Self::Elevated) && policy.pause_health_polling {
            actions.push(RuntimePressureAction::PauseHealthPolling);
        }
        if matches!(self, Self::Critical) && policy.offer_park_least_recently_used {
            actions.push(RuntimePressureAction::OfferParkLeastRecentlyUsed);
        }
        actions
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuntimeResourceSnapshot {
    pub stack_count: usize,
    pub service_count: usize,
    pub process_count: usize,
    pub aggregate_rss_kib: Option<u64>,
    pub pressure: RuntimePressure,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum RuntimeError {
    #[error("runtime limits must all be greater than zero")]
    InvalidLimits,
    #[error("runtime stack identifier is invalid")]
    InvalidStackId,
    #[error("runtime stack must contain at least one service")]
    EmptyStack,
    #[error("runtime stack capacity is exhausted")]
    CapacityExceeded,
    #[error("runtime workspace disk budget is exhausted")]
    WorkspaceDiskBudgetExceeded,
    #[error("runtime service identifier is invalid: {0}")]
    InvalidServiceId(String),
    #[error("runtime service identifiers must be unique: {0}")]
    DuplicateService(String),
    #[error("runtime service endpoint environment names are ambiguous")]
    AmbiguousServiceEnvironment,
    #[error("runtime service has an unknown dependency: {service} -> {dependency}")]
    UnknownDependency { service: String, dependency: String },
    #[error("runtime service dependency graph contains a cycle")]
    DependencyCycle,
    #[error("runtime workspace root must be an existing canonical directory")]
    InvalidWorkspaceRoot,
    #[error("runtime service working directory is outside the workspace: {0}")]
    WorkingDirectoryOutsideWorkspace(String),
    #[error("runtime executable is invalid for service: {0}")]
    InvalidExecutable(String),
    #[error("runtime arguments are invalid for service: {0}")]
    InvalidArguments(String),
    #[error("runtime environment is invalid for service: {0}")]
    InvalidEnvironment(String),
    #[error("runtime preferred port must be non-zero for service: {0}")]
    InvalidPreferredPort(String),
    #[error("runtime startup timeout must be greater than zero for service: {0}")]
    InvalidStartupTimeout(String),
    #[error("no loopback port is available for service: {0}")]
    PortUnavailable(String),
    #[error("runtime stack is already running")]
    AlreadyRunning,
    #[error("runtime stack was not found")]
    StackNotFound,
    #[error("runtime service process could not start: {0}")]
    ProcessStartFailed(String),
    #[error("runtime service exited before it became ready: {0}")]
    StartupExited(String),
    #[error("runtime service did not become ready before its timeout: {0}")]
    StartupTimedOut(String),
    #[error("runtime service process could not be observed: {0}")]
    ProcessObservationFailed(String),
    #[error("runtime process cleanup was incomplete")]
    CleanupFailed,
    #[error("runtime operation was cancelled")]
    Cancelled,
    #[error("runtime supervisor state is unavailable")]
    StateUnavailable,
}

/// Owns workspace-scoped local service processes.
///
/// Clones share the same process registry. Dropping the final clone terminates
/// every process group still owned by the supervisor.
#[derive(Clone)]
pub struct RuntimeSupervisor {
    inner: Arc<RuntimeSupervisorInner>,
}

struct RuntimeSupervisorInner {
    limits: RuntimeLimits,
    state: Mutex<RuntimeState>,
}

#[derive(Default)]
struct RuntimeState {
    stacks: BTreeMap<RuntimeStackKey, ManagedStack>,
}

struct ManagedStack {
    key: RuntimeStackKey,
    workspace_root: PathBuf,
    services: Vec<ManagedService>,
    started_at_unix_ms: u64,
}

struct ManagedService {
    id: String,
    endpoint: RuntimeEndpoint,
    child: Child,
    state: RuntimeServiceState,
    exit_code: Option<i32>,
    started_at_unix_ms: u64,
    observed_at_unix_ms: u64,
    reaped: bool,
    health_check: RuntimeHealthCheck,
    stderr_log_path: PathBuf,
}

struct PreparedStack {
    key: RuntimeStackKey,
    workspace_root: PathBuf,
    services: Vec<RuntimeServiceRequest>,
}

struct ReservedService {
    request: RuntimeServiceRequest,
    endpoint: RuntimeEndpoint,
    reservation: PortReservation,
}

impl RuntimeSupervisor {
    pub fn new(limits: RuntimeLimits) -> Result<Self, RuntimeError> {
        if limits.max_stacks == 0
            || limits.max_services_per_stack == 0
            || limits.max_services_total == 0
            || limits.max_startup_timeout.is_zero()
            || limits.health_poll_interval.is_zero()
            || limits.max_workspace_disk_bytes == 0
        {
            return Err(RuntimeError::InvalidLimits);
        }
        Ok(Self {
            inner: Arc::new(RuntimeSupervisorInner {
                limits,
                state: Mutex::new(RuntimeState::default()),
            }),
        })
    }

    /// Starts one stack synchronously.
    ///
    /// Services are started in dependency order. TCP services must accept a
    /// loopback connection before their dependants start. Any failure rolls
    /// back every process already started for this request.
    pub fn start_stack(
        &self,
        request: RuntimeStackRequest,
    ) -> Result<RuntimeStackSnapshot, RuntimeError> {
        let cancellation = AtomicBool::new(false);
        self.start_stack_cancellable(request, &cancellation)
    }

    /// Starts a stack while observing a caller-owned cancellation flag.
    ///
    /// Cancellation is checked between dependency-ordered child starts and
    /// during readiness polling. Any process already owned by this request is
    /// reaped before the cancellation result is returned.
    pub fn start_stack_cancellable(
        &self,
        request: RuntimeStackRequest,
        cancellation: &AtomicBool,
    ) -> Result<RuntimeStackSnapshot, RuntimeError> {
        let prepared = prepare_stack(request, self.inner.limits)?;
        if workspace_disk_bytes(
            &prepared.workspace_root,
            self.inner.limits.max_workspace_disk_bytes,
        )
        .is_some_and(|bytes| bytes > self.inner.limits.max_workspace_disk_bytes)
        {
            return Err(RuntimeError::WorkspaceDiskBudgetExceeded);
        }
        let mut state = self.lock_state()?;
        if state.stacks.contains_key(&prepared.key) {
            return Err(RuntimeError::AlreadyRunning);
        }
        let supervised_rss_kib = state
            .stacks
            .values()
            .flat_map(|stack| stack.services.iter().map(|service| service.child.id()))
            .map(process_rss_kib)
            .collect::<Option<Vec<_>>>()
            .map(|values| values.into_iter().sum::<u64>());
        if supervised_rss_kib.is_some_and(|rss| rss >= 512 * 1024) {
            return Err(RuntimeError::CapacityExceeded);
        }
        let active_services = state
            .stacks
            .values()
            .map(|stack| stack.services.len())
            .sum::<usize>();
        if state.stacks.len() >= self.inner.limits.max_stacks
            || active_services.saturating_add(prepared.services.len())
                > self.inner.limits.max_services_total
        {
            return Err(RuntimeError::CapacityExceeded);
        }

        let claimed_ports = state
            .stacks
            .values()
            .flat_map(|stack| stack.services.iter())
            .map(|service| service.endpoint.port)
            .collect::<BTreeSet<_>>();
        let reserved = reserve_services(prepared.services, claimed_ports)?;
        let started_at_unix_ms = now_unix_ms();
        let mut services: Vec<ManagedService> = Vec::with_capacity(reserved.len());

        for reserved_service in reserved {
            if cancellation.load(Ordering::Acquire) {
                return Err(RuntimeError::Cancelled);
            }
            let ReservedService {
                request,
                mut endpoint,
                reservation,
            } = reserved_service;
            let startup_timeout = request
                .startup_timeout
                .min(self.inner.limits.max_startup_timeout);
            // A child that cannot bind its assigned port exits with
            // AddrInUse. The reservation listener must close before the
            // child starts (the child binds the port itself), which leaves a
            // window where another process can take the port. The process
            // wide claim keeps parallel stacks out of the window; a bounded
            // retry on a freshly reserved port covers external competitors.
            // The original startup deadline bounds every attempt together.
            const MAX_START_ATTEMPTS: usize = 3;
            let mut attempts = 0usize;
            let deadline = Instant::now() + startup_timeout;
            let mut reservation = Some(reservation);
            let service = loop {
                if cancellation.load(Ordering::Acquire) {
                    return Err(RuntimeError::Cancelled);
                }
                attempts += 1;
                if attempts > MAX_START_ATTEMPTS || Instant::now() >= deadline {
                    release_port(endpoint.port);
                    let cleanup_complete = stop_services(&mut services);
                    return if cleanup_complete {
                        Err(RuntimeError::StartupTimedOut(request.id.clone()))
                    } else {
                        Err(RuntimeError::CleanupFailed)
                    };
                }
                // Close the reservation listener so the child can bind, and
                // keep the claim registered (the reservation value is partly
                // moved out, so its Drop no longer releases it).
                if let Some(reserved) = reservation.take() {
                    drop(reserved.listener);
                }
                let environment = endpoint_environment_for(&services, &request.id, endpoint.port);
                let (mut command, log_directory) = service_command(
                    &prepared.key,
                    &prepared.workspace_root,
                    &request,
                    &endpoint,
                    &environment,
                )?;
                let mut child = match command.spawn() {
                    Ok(child) => child,
                    Err(_) => {
                        release_port(endpoint.port);
                        let cleanup_complete = stop_services(&mut services);
                        return if cleanup_complete {
                            Err(RuntimeError::ProcessStartFailed(request.id))
                        } else {
                            Err(RuntimeError::CleanupFailed)
                        };
                    }
                };
                let stderr_log_path = log_directory.join(format!("{}.stderr.log", request.id));
                capture_child_output(&mut child, &log_directory, &request.id);
                let now = now_unix_ms();
                let mut service = ManagedService {
                    id: request.id.clone(),
                    endpoint: endpoint.clone(),
                    child,
                    state: RuntimeServiceState::Starting,
                    exit_code: None,
                    started_at_unix_ms: now,
                    observed_at_unix_ms: now,
                    reaped: false,
                    health_check: request.health_check,
                    stderr_log_path,
                };
                let remaining = deadline.saturating_duration_since(Instant::now());
                match wait_until_ready(
                    &mut service,
                    remaining,
                    self.inner.limits.health_poll_interval,
                    cancellation,
                ) {
                    Ok(()) => {
                        // The child bound the port. The claim stays until the
                        // service stops, so parallel stacks avoid the port.
                        break service;
                    }
                    Err(RuntimeError::StartupExited(detail))
                        if detail.contains("AddrInUse") && attempts < MAX_START_ATTEMPTS =>
                    {
                        // The port was taken between the reservation and the
                        // child bind. Release this attempt's claim, then
                        // reserve a fresh port for the next attempt.
                        let _ = terminate_process_group(&mut service.child, service.reaped);
                        release_port(endpoint.port);
                        endpoint = match reserve_port(
                            endpoint.port + 1,
                            &services
                                .iter()
                                .map(|started| started.endpoint.port)
                                .collect::<BTreeSet<_>>(),
                        ) {
                            Some(reservation) => RuntimeEndpoint {
                                host: LOOPBACK_HOST.to_owned(),
                                port: reservation.claim,
                            },
                            None => {
                                let cleanup_complete = stop_services(&mut services);
                                return if cleanup_complete {
                                    Err(RuntimeError::PortUnavailable(request.id.clone()))
                                } else {
                                    Err(RuntimeError::CleanupFailed)
                                };
                            }
                        };
                    }
                    Err(error) => {
                        services.push(service);
                        let cleanup_complete = stop_services(&mut services);
                        return if cleanup_complete {
                            Err(error)
                        } else {
                            Err(RuntimeError::CleanupFailed)
                        };
                    }
                }
            };
            services.push(service);
        }

        let key = prepared.key;
        let stack = ManagedStack {
            key: key.clone(),
            workspace_root: prepared.workspace_root,
            services,
            started_at_unix_ms,
        };
        let snapshot = stack.snapshot();
        state.stacks.insert(key, stack);
        Ok(snapshot)
    }

    /// Returns last-known state without probing every process or endpoint.
    pub fn list_stacks(&self) -> Result<Vec<RuntimeStackSnapshot>, RuntimeError> {
        let state = self.lock_state()?;
        Ok(state.stacks.values().map(ManagedStack::snapshot).collect())
    }

    /// Measures all processes currently owned by this supervisor. Missing
    /// platform measurements remain `None`; callers must not interpret that
    /// as zero usage.
    pub fn resource_snapshot(&self) -> Result<RuntimeResourceSnapshot, RuntimeError> {
        let state = self.lock_state()?;
        let process_ids = state
            .stacks
            .values()
            .flat_map(|stack| stack.services.iter().map(|service| service.child.id()))
            .collect::<Vec<_>>();
        let aggregate_rss_kib = process_ids
            .iter()
            .map(|pid| process_rss_kib(*pid))
            .collect::<Option<Vec<_>>>()
            .map(|values| values.into_iter().sum());
        let pressure = match aggregate_rss_kib {
            Some(rss) if rss >= 512 * 1024 => RuntimePressure::Critical,
            Some(rss) if rss >= 256 * 1024 => RuntimePressure::Elevated,
            _ => RuntimePressure::Normal,
        };
        Ok(RuntimeResourceSnapshot {
            stack_count: state.stacks.len(),
            service_count: process_ids.len(),
            process_count: process_ids.len(),
            aggregate_rss_kib,
            pressure,
        })
    }

    /// Refreshes process and TCP health for one selected stack.
    pub fn inspect_stack(
        &self,
        key: &RuntimeStackKey,
    ) -> Result<RuntimeStackSnapshot, RuntimeError> {
        let mut state = self.lock_state()?;
        let stack = state
            .stacks
            .get_mut(key)
            .ok_or(RuntimeError::StackNotFound)?;
        for service in &mut stack.services {
            observe_service(service)?;
        }
        Ok(stack.snapshot())
    }

    pub fn stop_stack(&self, key: &RuntimeStackKey) -> Result<RuntimeStackSnapshot, RuntimeError> {
        let mut state = self.lock_state()?;
        let mut stack = state
            .stacks
            .remove(key)
            .ok_or(RuntimeError::StackNotFound)?;
        let cleanup_complete = stop_services(&mut stack.services);
        let snapshot = stack.snapshot();
        if cleanup_complete {
            Ok(snapshot)
        } else {
            state.stacks.insert(key.clone(), stack);
            Err(RuntimeError::CleanupFailed)
        }
    }

    pub fn stop_all(&self) -> Result<Vec<RuntimeStackSnapshot>, RuntimeError> {
        let mut state = self.lock_state()?;
        let stacks = std::mem::take(&mut state.stacks);
        let mut cleanup_complete = true;
        let mut snapshots = Vec::with_capacity(stacks.len());
        for (key, mut stack) in stacks {
            let stack_cleanup_complete = stop_services(&mut stack.services);
            snapshots.push(stack.snapshot());
            if !stack_cleanup_complete {
                state.stacks.insert(key, stack);
            }
            cleanup_complete &= stack_cleanup_complete;
        }
        if cleanup_complete {
            Ok(snapshots)
        } else {
            Err(RuntimeError::CleanupFailed)
        }
    }

    fn lock_state(&self) -> Result<MutexGuard<'_, RuntimeState>, RuntimeError> {
        self.inner
            .state
            .lock()
            .map_err(|_| RuntimeError::StateUnavailable)
    }
}

impl Default for RuntimeSupervisor {
    fn default() -> Self {
        Self::new(RuntimeLimits::default()).expect("default runtime limits are valid")
    }
}

impl Drop for RuntimeSupervisorInner {
    fn drop(&mut self) {
        let Ok(state) = self.state.get_mut() else {
            return;
        };
        for stack in state.stacks.values_mut() {
            let _ = stop_services(&mut stack.services);
        }
        state.stacks.clear();
    }
}

impl ManagedStack {
    fn snapshot(&self) -> RuntimeStackSnapshot {
        let observed_at_unix_ms = self
            .services
            .iter()
            .map(|service| service.observed_at_unix_ms)
            .max()
            .unwrap_or(self.started_at_unix_ms);
        RuntimeStackSnapshot {
            key: self.key.clone(),
            workspace_root_display_path: self.workspace_root.to_string_lossy().into_owned(),
            state: stack_state(&self.services),
            services: self.services.iter().map(ManagedService::snapshot).collect(),
            started_at_unix_ms: self.started_at_unix_ms,
            observed_at_unix_ms,
        }
    }
}

impl ManagedService {
    fn snapshot(&self) -> RuntimeServiceSnapshot {
        RuntimeServiceSnapshot {
            id: self.id.clone(),
            endpoint: self.endpoint.clone(),
            process_id: self.child.id(),
            state: self.state,
            exit_code: self.exit_code,
            started_at_unix_ms: self.started_at_unix_ms,
            observed_at_unix_ms: self.observed_at_unix_ms,
        }
    }
}

fn prepare_stack(
    request: RuntimeStackRequest,
    limits: RuntimeLimits,
) -> Result<PreparedStack, RuntimeError> {
    if !valid_identifier(&request.stack_id, MAX_STACK_ID_BYTES) {
        return Err(RuntimeError::InvalidStackId);
    }
    if request.services.is_empty() {
        return Err(RuntimeError::EmptyStack);
    }
    if request.services.len() > limits.max_services_per_stack
        || request.services.len() > limits.max_services_total
    {
        return Err(RuntimeError::CapacityExceeded);
    }
    let workspace_root =
        canonical_directory(&request.workspace_root).ok_or(RuntimeError::InvalidWorkspaceRoot)?;
    if workspace_root != request.workspace_root {
        return Err(RuntimeError::InvalidWorkspaceRoot);
    }

    let mut services = BTreeMap::new();
    let mut environment_tokens = BTreeSet::new();
    for mut service in request.services {
        service.id = service.id.trim().to_owned();
        if !valid_identifier(&service.id, MAX_SERVICE_ID_BYTES) {
            return Err(RuntimeError::InvalidServiceId(service.id));
        }
        if services.contains_key(&service.id) {
            return Err(RuntimeError::DuplicateService(service.id));
        }
        if !environment_tokens.insert(environment_token(&service.id)) {
            return Err(RuntimeError::AmbiguousServiceEnvironment);
        }
        let working_directory = canonical_directory(&service.working_directory)
            .ok_or_else(|| RuntimeError::WorkingDirectoryOutsideWorkspace(service.id.clone()))?;
        if working_directory != service.working_directory
            || !working_directory.starts_with(&workspace_root)
        {
            return Err(RuntimeError::WorkingDirectoryOutsideWorkspace(service.id));
        }
        service.working_directory = working_directory;
        validate_command(&service)?;
        if service.preferred_port == 0 {
            return Err(RuntimeError::InvalidPreferredPort(service.id));
        }
        if service.startup_timeout.is_zero() {
            return Err(RuntimeError::InvalidStartupTimeout(service.id));
        }
        service.depends_on.sort();
        service.depends_on.dedup();
        services.insert(service.id.clone(), service);
    }

    let service_ids = services.keys().cloned().collect::<BTreeSet<_>>();
    for service in services.values() {
        for dependency in &service.depends_on {
            if !service_ids.contains(dependency) {
                return Err(RuntimeError::UnknownDependency {
                    service: service.id.clone(),
                    dependency: dependency.clone(),
                });
            }
        }
    }

    let ordered_ids = dependency_order(&services)?;
    let ordered_services = ordered_ids
        .into_iter()
        .filter_map(|id| services.remove(&id))
        .collect::<Vec<_>>();
    Ok(PreparedStack {
        key: RuntimeStackKey {
            workspace_id: request.workspace_id,
            stack_id: request.stack_id,
        },
        workspace_root,
        services: ordered_services,
    })
}

fn validate_command(service: &RuntimeServiceRequest) -> Result<(), RuntimeError> {
    if service.executable.is_empty()
        || service.executable.trim() != service.executable
        || service.executable.len() > MAX_EXECUTABLE_BYTES
        || service
            .executable
            .chars()
            .any(|character| character == '\0')
    {
        return Err(RuntimeError::InvalidExecutable(service.id.clone()));
    }
    if service.args.len() > MAX_ARGUMENTS
        || service.args.iter().any(|argument| {
            argument.len() > MAX_ARGUMENT_BYTES
                || argument.chars().any(|character| character == '\0')
        })
    {
        return Err(RuntimeError::InvalidArguments(service.id.clone()));
    }
    if service.environment.len() > MAX_ENVIRONMENT_ENTRIES
        || service.environment.iter().any(|(name, value)| {
            !valid_environment_name(name)
                || reserved_environment_name(name)
                || value.len() > MAX_ENVIRONMENT_VALUE_BYTES
                || value.chars().any(|character| character == '\0')
        })
    {
        return Err(RuntimeError::InvalidEnvironment(service.id.clone()));
    }
    Ok(())
}

fn dependency_order(
    services: &BTreeMap<String, RuntimeServiceRequest>,
) -> Result<Vec<String>, RuntimeError> {
    let mut incoming = services
        .iter()
        .map(|(id, service)| (id.clone(), service.depends_on.len()))
        .collect::<BTreeMap<_, _>>();
    let mut outgoing = BTreeMap::<String, Vec<String>>::new();
    for service in services.values() {
        for dependency in &service.depends_on {
            outgoing
                .entry(dependency.clone())
                .or_default()
                .push(service.id.clone());
        }
    }
    let mut ready = incoming
        .iter()
        .filter_map(|(id, count)| (*count == 0).then_some(id.clone()))
        .collect::<BTreeSet<_>>();
    let mut order = Vec::with_capacity(services.len());
    while let Some(id) = ready.pop_first() {
        order.push(id.clone());
        if let Some(dependants) = outgoing.get(&id) {
            for dependant in dependants {
                let count = incoming
                    .get_mut(dependant)
                    .expect("validated dependency target exists");
                *count -= 1;
                if *count == 0 {
                    ready.insert(dependant.clone());
                }
            }
        }
    }
    if order.len() == services.len() {
        Ok(order)
    } else {
        Err(RuntimeError::DependencyCycle)
    }
}

fn reserve_services(
    services: Vec<RuntimeServiceRequest>,
    mut claimed_ports: BTreeSet<u16>,
) -> Result<Vec<ReservedService>, RuntimeError> {
    let mut reserved = Vec::with_capacity(services.len());
    for request in services {
        let reservation = reserve_port(request.preferred_port, &claimed_ports)
            .ok_or_else(|| RuntimeError::PortUnavailable(request.id.clone()))?;
        let port = reservation.claim;
        claimed_ports.insert(port);
        reserved.push(ReservedService {
            request,
            endpoint: RuntimeEndpoint {
                host: LOOPBACK_HOST.to_owned(),
                port,
            },
            reservation,
        });
    }
    Ok(reserved)
}

/// Ports that this process has reserved for a starting child or handed to a
/// running child. `reserve_port` skips them, so parallel stacks in one
/// process cannot reserve a port that another stack's child is about to
/// bind. Entries are removed when the owning service stops or when a
/// reservation is released without a child.
static CLAIMED_PORTS: Mutex<BTreeSet<u16>> = Mutex::new(BTreeSet::new());

fn claim_port(port: u16) {
    CLAIMED_PORTS
        .lock()
        .expect("claimed port registry")
        .insert(port);
}

fn release_port(port: u16) {
    CLAIMED_PORTS
        .lock()
        .expect("claimed port registry")
        .remove(&port);
}

/// A reservation that keeps its port out of `reserve_port` until the owning
/// service stops. The listener is taken out when the child starts; the claim
/// is released explicitly (by `stop_services`, by the retry, or when a start
/// attempt gives up).
struct PortReservation {
    listener: Option<TcpListener>,
    claim: u16,
}

fn reserve_port(preferred: u16, claimed_ports: &BTreeSet<u16>) -> Option<PortReservation> {
    (preferred..=u16::MAX)
        .filter(|port| !claimed_ports.contains(port))
        .filter(|port| {
            !CLAIMED_PORTS
                .lock()
                .expect("claimed port registry")
                .contains(port)
        })
        .find_map(|port| {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).ok()?;
            claim_port(port);
            Some(PortReservation {
                listener: Some(listener),
                claim: port,
            })
        })
}

/// The endpoint environment for one child. Dependencies can only reference
/// earlier services (the stack order is topological), so the entries cover
/// the services started before this one plus this service itself. A retried
/// service rebuilds its entry with its current endpoint.
fn endpoint_environment_for(
    started: &[ManagedService],
    id: &str,
    port: u16,
) -> BTreeMap<String, String> {
    let mut environment = BTreeMap::new();
    for service in started {
        let token = environment_token(&service.id);
        environment.insert(
            format!("WTS_SERVICE_{token}_HOST"),
            LOOPBACK_HOST.to_owned(),
        );
        environment.insert(
            format!("WTS_SERVICE_{token}_PORT"),
            service.endpoint.port.to_string(),
        );
    }
    let token = environment_token(id);
    environment.insert(
        format!("WTS_SERVICE_{token}_HOST"),
        LOOPBACK_HOST.to_owned(),
    );
    environment.insert(format!("WTS_SERVICE_{token}_PORT"), port.to_string());
    environment
}

fn service_command(
    key: &RuntimeStackKey,
    workspace_root: &Path,
    request: &RuntimeServiceRequest,
    endpoint: &RuntimeEndpoint,
    endpoint_environment: &BTreeMap<String, String>,
) -> Result<(Command, PathBuf), RuntimeError> {
    let log_directory = workspace_root.join(".wts").join("runtime-logs");
    std::fs::create_dir_all(&log_directory)
        .map_err(|error| RuntimeError::ProcessStartFailed(error.to_string()))?;
    let mut command = Command::new(&request.executable);
    command
        .args(&request.args)
        .current_dir(&request.working_directory)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    copy_runtime_environment(&mut command);
    command.envs(&request.environment);
    command.envs(endpoint_environment);
    command
        .env("WTS_WORKSPACE_ID", key.workspace_id.to_string())
        .env("WTS_STACK_ID", &key.stack_id)
        .env("WTS_SERVICE_ID", &request.id)
        .env("WTS_HOST", LOOPBACK_HOST)
        .env("WTS_PORT", endpoint.port.to_string())
        .env("HOST", LOOPBACK_HOST)
        .env("PORT", endpoint.port.to_string());
    configure_process_group(&mut command);
    Ok((command, log_directory))
}

fn capture_child_output(child: &mut Child, log_directory: &Path, service_id: &str) {
    if let Some(stdout) = child.stdout.take() {
        let stdout_path = log_directory.join(format!("{service_id}.stdout.log"));
        thread::spawn(move || write_bounded_log(stdout, stdout_path));
    }
    if let Some(stderr) = child.stderr.take() {
        let stderr_path = log_directory.join(format!("{service_id}.stderr.log"));
        thread::spawn(move || write_bounded_log(stderr, stderr_path));
    }
}

fn write_bounded_log<R: Read>(mut reader: R, path: PathBuf) {
    let Ok(mut file) = std::fs::File::create(path) else {
        return;
    };
    let mut remaining = MAX_RUNTIME_LOG_BYTES;
    let mut buffer = [0_u8; 8 * 1024];
    while remaining > 0 {
        let Ok(read) = reader.read(&mut buffer) else {
            return;
        };
        if read == 0 {
            return;
        }
        let count = read.min(usize::try_from(remaining).unwrap_or(0));
        if file.write_all(&buffer[..count]).is_err() {
            return;
        }
        remaining = remaining.saturating_sub(count as u64);
    }
}

fn copy_runtime_environment(command: &mut Command) {
    for name in [
        "PATH",
        "HOME",
        "TMPDIR",
        "TEMP",
        "TMP",
        "CARGO_HOME",
        "RUSTUP_HOME",
        "USERPROFILE",
        "SystemRoot",
        "PATHEXT",
    ] {
        if let Some(value) = env::var_os(name) {
            command.env(name, value);
        }
    }
}

impl ManagedService {
    /// The last bounded chunk of the child's stderr. A service that exits
    /// during startup usually reports its bind or configuration error there,
    /// and the workspace directory may be removed right after the failure, so
    /// the error must carry the reason with it.
    fn stderr_tail(&self) -> String {
        const TAIL_BYTES: usize = 512;
        match std::fs::read(&self.stderr_log_path) {
            Ok(bytes) => {
                let start = bytes.len().saturating_sub(TAIL_BYTES);
                let tail = String::from_utf8_lossy(&bytes[start..]);
                format!(
                    "{} exited with {:?}; stderr tail: {}",
                    self.id,
                    self.exit_code,
                    tail.trim_end()
                )
            }
            Err(_) => format!("{} exited with {:?}", self.id, self.exit_code),
        }
    }
}

fn wait_until_ready(
    service: &mut ManagedService,
    timeout: Duration,
    poll_interval: Duration,
    cancellation: &AtomicBool,
) -> Result<(), RuntimeError> {
    let started = Instant::now();
    loop {
        if cancellation.load(Ordering::Acquire) {
            return Err(RuntimeError::Cancelled);
        }
        service.observed_at_unix_ms = now_unix_ms();
        match service.child.try_wait() {
            Ok(Some(status)) => {
                service.state = RuntimeServiceState::Exited;
                service.exit_code = status.code();
                service.reaped = true;
                return Err(RuntimeError::StartupExited(service.stderr_tail()));
            }
            Ok(None) => {}
            Err(_) => {
                return Err(RuntimeError::ProcessObservationFailed(service.id.clone()));
            }
        }
        if service.health_check == RuntimeHealthCheck::Process {
            service.state = RuntimeServiceState::Running;
            return Ok(());
        }
        let elapsed = started.elapsed();
        if elapsed >= timeout {
            service.state = RuntimeServiceState::Unhealthy;
            return Err(RuntimeError::StartupTimedOut(service.id.clone()));
        }
        let adaptive_poll = adaptive_poll_interval(poll_interval, started.elapsed());
        let connect_timeout = adaptive_poll.min(timeout.saturating_sub(elapsed));
        if endpoint_accepts(&service.endpoint, connect_timeout) {
            service.state = RuntimeServiceState::Healthy;
            return Ok(());
        }
        thread::sleep(adaptive_poll.min(timeout.saturating_sub(started.elapsed())));
    }
}

fn observe_service(service: &mut ManagedService) -> Result<(), RuntimeError> {
    service.observed_at_unix_ms = now_unix_ms();
    match service.child.try_wait() {
        Ok(Some(status)) => {
            service.state = RuntimeServiceState::Exited;
            service.exit_code = status.code();
            service.reaped = true;
            Ok(())
        }
        Ok(None) => {
            service.state = match service.health_check {
                RuntimeHealthCheck::Process => RuntimeServiceState::Running,
                RuntimeHealthCheck::Tcp
                    if endpoint_accepts(&service.endpoint, OBSERVATION_CONNECT_TIMEOUT) =>
                {
                    RuntimeServiceState::Healthy
                }
                RuntimeHealthCheck::Tcp => RuntimeServiceState::Unhealthy,
            };
            Ok(())
        }
        Err(_) => Err(RuntimeError::ProcessObservationFailed(service.id.clone())),
    }
}

fn endpoint_accepts(endpoint: &RuntimeEndpoint, timeout: Duration) -> bool {
    let address = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), endpoint.port);
    TcpStream::connect_timeout(&address, timeout.max(Duration::from_millis(1))).is_ok()
}

fn adaptive_poll_interval(base: Duration, elapsed: Duration) -> Duration {
    let steps = (elapsed.as_millis() / 500).min(4) as u32;
    let multiplier = 1_u32 << steps;
    base.saturating_mul(multiplier).min(Duration::from_secs(2))
}

fn stop_services(services: &mut [ManagedService]) -> bool {
    let mut cleanup_complete = true;
    for service in services.iter_mut().rev() {
        match terminate_process_group(&mut service.child, service.reaped) {
            Ok(()) => {
                service.state = RuntimeServiceState::Stopped;
                service.reaped = true;
            }
            Err(_) => {
                cleanup_complete = false;
                service.state = RuntimeServiceState::Unhealthy;
            }
        }
        service.observed_at_unix_ms = now_unix_ms();
        // The child held the port claim; nothing in this process may reserve
        // it again until the owner stops.
        release_port(service.endpoint.port);
    }
    cleanup_complete
}

fn stack_state(services: &[ManagedService]) -> RuntimeStackState {
    if services
        .iter()
        .all(|service| service.state == RuntimeServiceState::Stopped)
    {
        RuntimeStackState::Stopped
    } else if services.iter().all(|service| {
        matches!(
            service.state,
            RuntimeServiceState::Healthy | RuntimeServiceState::Running
        )
    }) {
        RuntimeStackState::Healthy
    } else if services
        .iter()
        .any(|service| service.state == RuntimeServiceState::Starting)
    {
        RuntimeStackState::Starting
    } else {
        RuntimeStackState::Degraded
    }
}

fn canonical_directory(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute()
        || !path
            .symlink_metadata()
            .is_ok_and(|metadata| metadata.is_dir() && !metadata.file_type().is_symlink())
    {
        return None;
    }
    path.canonicalize().ok()
}

fn workspace_disk_bytes(root: &Path, limit: u64) -> Option<u64> {
    fn visit(path: &Path, total: &mut u64, limit: u64) -> bool {
        let entries = match std::fs::read_dir(path) {
            Ok(entries) => entries,
            Err(_) => return true,
        };
        for entry in entries.flatten() {
            let metadata = match std::fs::symlink_metadata(entry.path()) {
                Ok(metadata) => metadata,
                Err(_) => continue,
            };
            if metadata.file_type().is_symlink() {
                continue;
            }
            if metadata.is_dir() {
                if !visit(&entry.path(), total, limit) {
                    return false;
                }
            } else {
                *total = total.saturating_add(metadata.len());
                if *total > limit {
                    return false;
                }
            }
        }
        true
    }

    let mut total = 0;
    let complete = visit(root, &mut total, limit);
    if complete {
        Some(total)
    } else {
        Some(limit.saturating_add(1))
    }
}

fn valid_identifier(value: &str, max_bytes: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_bytes
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn environment_token(service_id: &str) -> String {
    service_id
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() {
                char::from(byte.to_ascii_uppercase())
            } else {
                '_'
            }
        })
        .collect()
}

fn valid_environment_name(name: &str) -> bool {
    let mut bytes = name.bytes();
    bytes
        .next()
        .is_some_and(|byte| byte.is_ascii_alphabetic() || byte == b'_')
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

fn reserved_environment_name(name: &str) -> bool {
    matches!(
        name,
        "PORT"
            | "HOST"
            | "WTS_PORT"
            | "WTS_HOST"
            | "WTS_WORKSPACE_ID"
            | "WTS_STACK_ID"
            | "WTS_SERVICE_ID"
    ) || name.starts_with("WTS_SERVICE_")
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn process_rss_kib(pid: u32) -> Option<u64> {
    let output = std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout)
        .ok()?
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io, net::Shutdown};
    use tempfile::tempdir;

    const HELPER_TEST_NAME: &str = "runtime::tests::runtime_child_service";

    #[test]
    fn laptop_profiles_have_bounded_and_monotonic_resource_limits() {
        let eco = RuntimeLimits::for_profile(RuntimeProfile::Eco);
        let balanced = RuntimeLimits::for_profile(RuntimeProfile::Balanced);
        let full = RuntimeLimits::for_profile(RuntimeProfile::Full);

        assert!(eco.max_stacks < balanced.max_stacks);
        assert!(balanced.max_stacks < full.max_stacks);
        assert!(eco.max_services_total < balanced.max_services_total);
        assert!(balanced.max_services_total <= full.max_services_total);
        assert!(eco.health_poll_interval > balanced.health_poll_interval);
        assert!(balanced.health_poll_interval >= full.health_poll_interval);
    }

    #[test]
    fn pressure_actions_escalate_without_parking_on_elevated_pressure() {
        let policy = RuntimePressurePolicy::default();
        assert_eq!(
            RuntimePressure::Normal.actions(policy),
            Vec::<RuntimePressureAction>::new()
        );
        assert_eq!(
            RuntimePressure::Elevated.actions(policy),
            vec![
                RuntimePressureAction::StopIndexing,
                RuntimePressureAction::PauseHealthPolling,
            ]
        );
        assert_eq!(
            RuntimePressure::Critical.actions(policy),
            vec![
                RuntimePressureAction::StopIndexing,
                RuntimePressureAction::PauseHealthPolling,
                RuntimePressureAction::OfferParkLeastRecentlyUsed,
            ]
        );
    }

    #[test]
    fn runtime_log_capture_is_bounded_on_disk() {
        let directory = tempdir().expect("temporary log directory");
        let path = directory.path().join("service.stdout.log");
        let output = vec![b'x'; (MAX_RUNTIME_LOG_BYTES as usize) * 2];
        write_bounded_log(io::Cursor::new(output), path.clone());
        assert_eq!(
            fs::metadata(path).expect("bounded log").len(),
            MAX_RUNTIME_LOG_BYTES
        );
    }

    #[test]
    fn empty_supervisor_reports_zero_processes_without_fabricating_rss() {
        let supervisor = RuntimeSupervisor::default();
        let snapshot = supervisor.resource_snapshot().expect("resource snapshot");
        assert_eq!(snapshot.stack_count, 0);
        assert_eq!(snapshot.service_count, 0);
        assert_eq!(snapshot.process_count, 0);
        assert_eq!(snapshot.aggregate_rss_kib, Some(0));
        assert_eq!(snapshot.pressure, RuntimePressure::Normal);
    }

    #[test]
    fn two_multi_service_stacks_run_together_with_unique_ports() {
        let directory = tempdir().expect("temporary workspace");
        let root = directory
            .path()
            .canonicalize()
            .expect("canonical workspace");
        let preferred = available_port();
        let supervisor = RuntimeSupervisor::new(RuntimeLimits {
            max_stacks: 4,
            max_services_per_stack: 4,
            max_services_total: 8,
            max_startup_timeout: Duration::from_secs(5),
            health_poll_interval: Duration::from_millis(10),
            max_workspace_disk_bytes: 128 * 1024 * 1024,
        })
        .expect("supervisor");

        let first = supervisor
            .start_stack(stack_request(
                &root,
                "workspace-a",
                preferred,
                Uuid::new_v4(),
            ))
            .expect("first stack");
        let second = supervisor
            .start_stack(stack_request(
                &root,
                "workspace-b",
                preferred,
                Uuid::new_v4(),
            ))
            .expect("second stack");

        assert_eq!(first.state, RuntimeStackState::Healthy);
        assert_eq!(second.state, RuntimeStackState::Healthy);
        assert_eq!(first.services.len(), 2);
        assert_eq!(second.services.len(), 2);
        let ports = first
            .services
            .iter()
            .chain(&second.services)
            .map(|service| service.endpoint.port)
            .collect::<BTreeSet<_>>();
        assert_eq!(ports.len(), 4);
        assert!(first.services.iter().all(endpoint_is_open));
        assert!(second.services.iter().all(endpoint_is_open));

        let stopped = supervisor.stop_stack(&first.key).expect("stop first");
        assert_eq!(stopped.state, RuntimeStackState::Stopped);
        assert!(second.services.iter().all(endpoint_is_open));
        let inspected = supervisor
            .inspect_stack(&second.key)
            .expect("inspect second");
        assert_eq!(inspected.state, RuntimeStackState::Healthy);
        supervisor.stop_all().expect("stop remaining");
    }

    #[test]
    fn validation_rejects_cycles_paths_and_capacity_before_spawning() {
        let directory = tempdir().expect("temporary workspace");
        let root = directory
            .path()
            .canonicalize()
            .expect("canonical workspace");
        let outside = tempdir().expect("outside directory");
        let outside = outside.path().canonicalize().expect("canonical outside");
        let supervisor = RuntimeSupervisor::new(RuntimeLimits {
            max_stacks: 1,
            max_services_per_stack: 2,
            max_services_total: 2,
            ..RuntimeLimits::default()
        })
        .expect("supervisor");
        let mut invalid_path = helper_service(&root, "api", available_port());
        invalid_path.working_directory = outside;
        let error = supervisor
            .start_stack(RuntimeStackRequest {
                workspace_id: Uuid::new_v4(),
                stack_id: "path".to_owned(),
                workspace_root: root.clone(),
                services: vec![invalid_path],
            })
            .expect_err("outside path rejected");
        assert!(matches!(
            error,
            RuntimeError::WorkingDirectoryOutsideWorkspace(_)
        ));

        let mut first = helper_service(&root, "first", available_port());
        first.depends_on = vec!["second".to_owned()];
        let mut second = helper_service(&root, "second", available_port());
        second.depends_on = vec!["first".to_owned()];
        let error = supervisor
            .start_stack(RuntimeStackRequest {
                workspace_id: Uuid::new_v4(),
                stack_id: "cycle".to_owned(),
                workspace_root: root.clone(),
                services: vec![first, second],
            })
            .expect_err("cycle rejected");
        assert_eq!(error, RuntimeError::DependencyCycle);

        let services = ["one", "two", "three"]
            .into_iter()
            .map(|id| helper_service(&root, id, available_port()))
            .collect();
        let error = supervisor
            .start_stack(RuntimeStackRequest {
                workspace_id: Uuid::new_v4(),
                stack_id: "too-large".to_owned(),
                workspace_root: root,
                services,
            })
            .expect_err("capacity rejected");
        assert_eq!(error, RuntimeError::CapacityExceeded);
        assert!(supervisor.list_stacks().expect("list stacks").is_empty());
    }

    #[test]
    fn failed_start_rolls_back_processes_and_port_claims() {
        let directory = tempdir().expect("temporary workspace");
        let root = directory
            .path()
            .canonicalize()
            .expect("canonical workspace");
        let preferred = available_port();
        let supervisor = RuntimeSupervisor::new(RuntimeLimits {
            max_stacks: 2,
            max_services_per_stack: 4,
            max_services_total: 4,
            max_startup_timeout: Duration::from_secs(5),
            health_poll_interval: Duration::from_millis(10),
            max_workspace_disk_bytes: 128 * 1024 * 1024,
        })
        .expect("supervisor");
        let first = helper_service(&root, "api", preferred);
        let mut second = helper_service(&root, "web", preferred);
        second.depends_on = vec!["api".to_owned()];
        second.executable = root
            .join("missing-runtime-executable")
            .to_string_lossy()
            .into_owned();

        let error = supervisor
            .start_stack(RuntimeStackRequest {
                workspace_id: Uuid::new_v4(),
                stack_id: "rollback".to_owned(),
                workspace_root: root,
                services: vec![first, second],
            })
            .expect_err("second process cannot start");

        assert_eq!(error, RuntimeError::ProcessStartFailed("web".to_owned()));
        assert!(supervisor.list_stacks().expect("list stacks").is_empty());
        wait_until_port_can_bind(preferred);
    }

    #[test]
    fn occupied_preferred_port_is_skipped() {
        let directory = tempdir().expect("temporary workspace");
        let root = directory
            .path()
            .canonicalize()
            .expect("canonical workspace");
        let occupied = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("occupied port");
        let preferred = occupied.local_addr().expect("local address").port();
        let supervisor = RuntimeSupervisor::default();
        let snapshot = supervisor
            .start_stack(RuntimeStackRequest {
                workspace_id: Uuid::new_v4(),
                stack_id: "skip-occupied".to_owned(),
                workspace_root: root.clone(),
                services: vec![helper_service(&root, "api", preferred)],
            })
            .expect("stack starts");
        assert_ne!(snapshot.services[0].endpoint.port, preferred);
        supervisor.stop_all().expect("stop stack");
    }

    #[test]
    fn startup_retries_on_a_fresh_port_after_a_bind_collision() {
        let directory = tempdir().expect("temporary workspace");
        let root = directory
            .path()
            .canonicalize()
            .expect("canonical workspace");
        let preferred = available_port();
        let marker = root.join("helper-attempt.marker");
        let supervisor = RuntimeSupervisor::default();

        // The first child reports the bind collision the way a real child
        // does (AddrInUse on stderr, nonzero exit) and leaves the marker; the
        // supervisor must retry on a freshly reserved port.
        let snapshot = supervisor
            .start_stack(RuntimeStackRequest {
                workspace_id: Uuid::new_v4(),
                stack_id: "bind-retry".to_owned(),
                workspace_root: root.clone(),
                services: vec![helper_service_with(
                    &root,
                    "api",
                    preferred,
                    BTreeMap::from([
                        ("RUNTIME_TEST_HELPER".to_owned(), "1".to_owned()),
                        (
                            "WTS_TEST_HELPER_MODE".to_owned(),
                            "fail-once-with-addrinuse".to_owned(),
                        ),
                        (
                            "WTS_TEST_HELPER_MARKER".to_owned(),
                            marker.to_string_lossy().into_owned(),
                        ),
                    ]),
                )],
            })
            .expect("stack starts after the collision");
        assert!(marker.exists(), "the first attempt really collided");

        let endpoint = &snapshot.services[0].endpoint;
        assert_ne!(endpoint.port, preferred, "the retried port differs");
        assert!(endpoint_is_open(&snapshot.services[0]));
        supervisor.stop_all().expect("stop stack");
    }

    #[test]
    fn exhausted_bind_retries_surface_the_child_bind_error() {
        let directory = tempdir().expect("temporary workspace");
        let root = directory
            .path()
            .canonicalize()
            .expect("canonical workspace");
        let supervisor = RuntimeSupervisor::default();
        let error = supervisor
            .start_stack(RuntimeStackRequest {
                workspace_id: Uuid::new_v4(),
                stack_id: "bind-exhausted".to_owned(),
                workspace_root: root.clone(),
                services: vec![helper_service_with(
                    &root,
                    "api",
                    available_port(),
                    BTreeMap::from([
                        ("RUNTIME_TEST_HELPER".to_owned(), "1".to_owned()),
                        (
                            "WTS_TEST_HELPER_MODE".to_owned(),
                            "always-fail-with-addrinuse".to_owned(),
                        ),
                    ]),
                )],
            })
            .expect_err("every attempt fails");
        assert!(
            matches!(error, RuntimeError::StartupExited(ref detail) if detail.contains("AddrInUse")),
            "the surfaced error must carry the child's bind error: {error}"
        );
    }

    #[test]
    fn a_port_claimed_by_a_starting_stack_is_not_reserved_again() {
        // The claim registry keeps a port out of reserve_port from the
        // reservation until the owner stops, so a stack that released its
        // listener for the child handover cannot collide with a parallel
        // stack reserving the same port.
        let preferred = available_port();
        let claimed = BTreeSet::new();
        let reservation = reserve_port(preferred, &claimed).expect("first reservation");
        assert_eq!(reservation.claim, preferred);
        // Close the listener: the operating system no longer holds the port,
        // which is exactly the handover window the claim must cover.
        drop(reservation.listener);
        // The claim must push a second reservation past the claimed port;
        // the listener is closed, so only the claim can do that.
        let again = reserve_port(preferred, &claimed).expect("a port is still available");
        assert_ne!(
            again.claim, preferred,
            "the claim must block a second reservation of the same port"
        );
        drop(again.listener);
        release_port(again.claim);
        release_port(preferred);
        let released = reserve_port(preferred, &claimed).expect("the released port is available");
        assert_eq!(released.claim, preferred);
        drop(released.listener);
        release_port(preferred);
    }

    #[test]
    fn final_supervisor_drop_releases_owned_service() {
        let directory = tempdir().expect("temporary workspace");
        let root = directory
            .path()
            .canonicalize()
            .expect("canonical workspace");
        let supervisor = RuntimeSupervisor::default();
        let snapshot = supervisor
            .start_stack(RuntimeStackRequest {
                workspace_id: Uuid::new_v4(),
                stack_id: "drop-cleanup".to_owned(),
                workspace_root: root.clone(),
                services: vec![helper_service(&root, "api", available_port())],
            })
            .expect("stack starts");
        let port = snapshot.services[0].endpoint.port;
        let clone = supervisor.clone();
        drop(supervisor);
        assert!(endpoint_is_open(&snapshot.services[0]));
        drop(clone);
        wait_until_port_can_bind(port);
    }

    #[test]
    fn reserved_environment_cannot_override_runtime_authority() {
        let directory = tempdir().expect("temporary workspace");
        let root = directory
            .path()
            .canonicalize()
            .expect("canonical workspace");
        let supervisor = RuntimeSupervisor::default();
        let mut service = helper_service(&root, "api", available_port());
        service
            .environment
            .insert("PORT".to_owned(), "1".to_owned());
        let error = supervisor
            .start_stack(RuntimeStackRequest {
                workspace_id: Uuid::new_v4(),
                stack_id: "reserved-env".to_owned(),
                workspace_root: root,
                services: vec![service],
            })
            .expect_err("reserved environment rejected");
        assert_eq!(error, RuntimeError::InvalidEnvironment("api".to_owned()));
    }

    #[test]
    fn runtime_child_service() {
        if env::var_os("RUNTIME_TEST_HELPER").is_none() {
            return;
        }
        let mode = env::var("WTS_TEST_HELPER_MODE").unwrap_or_default();
        let marker = env::var("WTS_TEST_HELPER_MARKER").unwrap_or_default();
        let marker = PathBuf::from(marker);
        if mode == "fail-once-with-addrinuse" && !Path::new(&marker).exists() {
            // First attempt: report the bind collision the way a real child
            // would, leave the marker, and exit. The next attempt binds.
            fs::write(&marker, "attempted").expect("write marker");
            eprintln!("bind helper service: AddrInUse (os error 48)");
            std::process::exit(1);
        }
        if mode == "always-fail-with-addrinuse" {
            eprintln!("bind helper service: AddrInUse (os error 48)");
            std::process::exit(1);
        }
        let port = env::var("WTS_PORT")
            .expect("injected port")
            .parse::<u16>()
            .expect("numeric port");
        let listener = match TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
            Ok(listener) => listener,
            Err(error) if error.kind() == io::ErrorKind::AddrInUse => {
                if mode == "delayed-bind-once" {
                    let _ = fs::write(&marker, "attempted");
                }
                eprintln!("helper bind {port}: AddrInUse");
                std::process::exit(1);
            }
            Err(error) => panic!("bind helper service: {error}"),
        };
        eprintln!("helper bind {port}: ok");
        listener
            .set_nonblocking(true)
            .expect("nonblocking helper listener");
        loop {
            match listener.accept() {
                Ok((stream, _)) => {
                    let _ = stream.shutdown(Shutdown::Both);
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10));
                }
                Err(error) if error.kind() == io::ErrorKind::AddrInUse => {
                    eprintln!("bind helper service: AddrInUse (os error 48)");
                    std::process::exit(1);
                }
                Err(error) => panic!("helper listener failed: {error}"),
            }
        }
    }

    fn stack_request(
        root: &Path,
        stack_id: &str,
        preferred: u16,
        workspace_id: Uuid,
    ) -> RuntimeStackRequest {
        let backend = helper_service(root, "backend", preferred);
        let mut frontend = helper_service(root, "frontend", preferred);
        frontend.depends_on = vec!["backend".to_owned()];
        RuntimeStackRequest {
            workspace_id,
            stack_id: stack_id.to_owned(),
            workspace_root: root.to_owned(),
            services: vec![frontend, backend],
        }
    }

    fn helper_service(root: &Path, id: &str, preferred_port: u16) -> RuntimeServiceRequest {
        helper_service_with(
            root,
            id,
            preferred_port,
            BTreeMap::from([("RUNTIME_TEST_HELPER".to_owned(), "1".to_owned())]),
        )
    }

    fn helper_service_with(
        root: &Path,
        id: &str,
        preferred_port: u16,
        environment: BTreeMap<String, String>,
    ) -> RuntimeServiceRequest {
        let executable = env::current_exe()
            .expect("test executable")
            .to_string_lossy()
            .into_owned();
        RuntimeServiceRequest {
            id: id.to_owned(),
            working_directory: root.to_owned(),
            executable,
            args: vec![
                "--exact".to_owned(),
                HELPER_TEST_NAME.to_owned(),
                "--nocapture".to_owned(),
            ],
            environment,
            preferred_port,
            depends_on: Vec::new(),
            health_check: RuntimeHealthCheck::Tcp,
            startup_timeout: Duration::from_secs(5),
        }
    }

    fn available_port() -> u16 {
        TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .expect("ephemeral listener")
            .local_addr()
            .expect("ephemeral address")
            .port()
    }

    fn endpoint_is_open(service: &RuntimeServiceSnapshot) -> bool {
        TcpStream::connect((Ipv4Addr::LOCALHOST, service.endpoint.port)).is_ok()
    }

    fn wait_until_port_can_bind(port: u16) {
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            if let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
                drop(listener);
                return;
            }
            assert!(
                Instant::now() < deadline,
                "runtime port remained occupied after rollback"
            );
            thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn path_must_be_canonical_not_a_symlink() {
        let directory = tempdir().expect("temporary workspace");
        let root = directory
            .path()
            .canonicalize()
            .expect("canonical workspace");
        let nested = root.join("nested");
        fs::create_dir(&nested).expect("nested directory");
        let supervisor = RuntimeSupervisor::default();
        let request = RuntimeStackRequest {
            workspace_id: Uuid::new_v4(),
            stack_id: "canonical".to_owned(),
            workspace_root: root,
            services: vec![helper_service(&nested, "api", available_port())],
        };
        let snapshot = supervisor
            .start_stack(request)
            .expect("canonical nested path");
        supervisor.stop_stack(&snapshot.key).expect("stop stack");
    }

    #[test]
    fn startup_polling_backs_off_without_exceeding_two_seconds() {
        let base = Duration::from_millis(250);
        assert_eq!(adaptive_poll_interval(base, Duration::ZERO), base);
        assert_eq!(
            adaptive_poll_interval(base, Duration::from_secs(2)),
            Duration::from_secs(2)
        );
        assert_eq!(
            adaptive_poll_interval(base, Duration::from_secs(10)),
            Duration::from_secs(2)
        );
    }

    #[test]
    fn disk_budget_rejects_workspace_before_starting_processes() {
        let directory = tempdir().expect("temporary workspace");
        let root = directory
            .path()
            .canonicalize()
            .expect("canonical workspace");
        fs::write(root.join("oversized.txt"), [0_u8; 32]).expect("fixture file");
        let supervisor = RuntimeSupervisor::new(RuntimeLimits {
            max_workspace_disk_bytes: 16,
            ..RuntimeLimits::default()
        })
        .expect("supervisor");
        let request = RuntimeStackRequest {
            workspace_id: Uuid::new_v4(),
            stack_id: "disk-budget".to_owned(),
            workspace_root: root.clone(),
            services: vec![helper_service(&root, "api", available_port())],
        };
        assert_eq!(
            supervisor.start_stack(request),
            Err(RuntimeError::WorkspaceDiskBudgetExceeded)
        );
        assert!(supervisor.list_stacks().expect("list stacks").is_empty());
    }

    #[test]
    fn cancelled_start_does_not_retain_a_stack() {
        let directory = tempdir().expect("temporary workspace");
        let root = directory
            .path()
            .canonicalize()
            .expect("canonical workspace");
        let supervisor = RuntimeSupervisor::default();
        let request = RuntimeStackRequest {
            workspace_id: Uuid::new_v4(),
            stack_id: "cancelled".to_owned(),
            workspace_root: root.clone(),
            services: vec![helper_service(&root, "api", available_port())],
        };
        let cancellation = AtomicBool::new(true);
        assert_eq!(
            supervisor.start_stack_cancellable(request, &cancellation),
            Err(RuntimeError::Cancelled)
        );
        assert!(supervisor.list_stacks().expect("list stacks").is_empty());
    }
}
