import { Button, SectionHeading } from "@mole/design-system";
import { GITHUB_URL, PRICING } from "../copy";

export function Pricing() {
  return (
    <section className="section section-pricing" id="pricing">
      <div className="mole-wrap">
        <SectionHeading eyebrow={PRICING.eyebrow} title={PRICING.title}>
          {PRICING.subhead}
        </SectionHeading>
        <div className="pricing-grid">
          {PRICING.tiers.map((tier) => (
            <article
              key={tier.id}
              className={`pricing-card mole-card ${tier.featured ? "is-featured" : ""}`}
            >
              <p className="pricing-kicker">{tier.kicker}</p>
              <h3>{tier.name}</h3>
              <p className="pricing-price">
                <span>{tier.price}</span>
                {tier.priceNote ? <small>{tier.priceNote}</small> : null}
              </p>
              <p className="pricing-blurb">{tier.blurb}</p>
              <ul>
                {tier.features.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
              {tier.id === "oss" ? (
                <Button
                  variant="secondary"
                  onClick={() => window.open(GITHUB_URL, "_blank", "noopener,noreferrer")}
                >
                  {tier.cta}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  onClick={() => {
                    window.location.href =
                      "mailto:hello@prushtech.com?subject=Mole%20Cloud%20early%20access";
                  }}
                >
                  {tier.cta}
                </Button>
              )}
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
