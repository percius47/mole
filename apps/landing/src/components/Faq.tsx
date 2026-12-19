import { useState } from "react";
import { SectionHeading } from "@mole/design-system";
import { FAQS } from "../copy";

export function Faq() {
  const [open, setOpen] = useState(0);

  return (
    <section className="section" id="faq">
      <div className="mole-wrap">
        <SectionHeading eyebrow="FAQ" title="Questions from the burrow." />
        <div className="faq-list">
          {FAQS.map((item, i) => {
            const expanded = open === i;
            return (
              <div className={`faq-item mole-card ${expanded ? "is-open" : ""}`} key={item.q}>
                <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? -1 : i)}>
                  {item.q}
                </button>
                {expanded ? <p>{item.a}</p> : null}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
