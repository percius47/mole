import { SectionHeading } from "@mole/design-system";
import { WHY } from "../copy";

export function WhyMole() {
  return (
    <section className="section section-why" id="why">
      <div className="mole-wrap why-layout">
        <SectionHeading eyebrow="Why Mole" title={WHY.heading} />
        <div className="why-copy">
          {WHY.paragraphs.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      </div>
    </section>
  );
}
