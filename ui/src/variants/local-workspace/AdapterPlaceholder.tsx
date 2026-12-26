import { Glyph } from "./Glyph";
import styles from "./LocalWorkspace.module.css";

export function AdapterPlaceholder({
  eyebrow,
  title,
  description,
  next,
}: {
  eyebrow: string;
  title: string;
  description: string;
  next: string;
}) {
  return (
    <div className={styles.adapterPlaceholder}>
      <span className={styles.adapterIcon}>
        <Glyph name="plug" size={22} />
      </span>
      <small>{eyebrow}</small>
      <h2>{title}</h2>
      <p>{description}</p>
      <span className={styles.adapterNext}>{next}</span>
    </div>
  );
}
