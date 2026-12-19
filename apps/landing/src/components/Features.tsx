import { SectionHeading } from "@mole/design-system";
import { FEATURES } from "../copy";

export function Features() {
  return (
    <section className="section" id="features">
      <div className="mole-wrap">
        <SectionHeading eyebrow="What ships in v1" title="Three jobs. Done underground.">
          Tracing, non-destructive setup, and laptop-to-AWS self-hosting.
        </SectionHeading>
        <div className="feature-grid">
          {FEATURES.map((block) => (
            <article className="feature-card mole-card" key={block.title}>
              <h3>{block.title}</h3>
              <p className="feature-kicker">{block.kicker}</p>
              <ul>
                {block.items.map((item) => (
                  <li key={item.label}>
                    <strong>{item.label}.</strong> {item.body}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
