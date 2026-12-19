import { Button, MoleMascot, TerminalPill, TunnelCrossSection } from "@mole/design-system";
import { GITHUB_URL, HERO } from "../copy";

export function Hero() {
  return (
    <section className="hero mole-grain" id="top">
      <div className="mole-wrap hero-grid">
        <div className="hero-copy">
          <p className="mole-kicker">{HERO.eyebrow}</p>
          <h1>{HERO.h1}</h1>
          <p className="hero-sub">{HERO.subhead}</p>
          <div className="hero-ctas">
            <TerminalPill command={HERO.primaryCta} label="Copy mole start" />
            <Button
              variant="secondary"
              onClick={() => window.open(GITHUB_URL, "_blank", "noopener,noreferrer")}
            >
              View on GitHub
            </Button>
            <Button
              variant="ghost"
              onClick={() => document.getElementById("quickstart")?.scrollIntoView({ behavior: "smooth" })}
            >
              Deploy on AWS
            </Button>
          </div>
          <p className="hero-clone mole-muted">{HERO.cloneHint}</p>
          <p className="hero-micro">{HERO.micro}</p>
        </div>
        <div className="hero-visual">
          <TunnelCrossSection activeLayer="otlp" progress={0.55} className="hero-tunnel" />
          <div className="hero-mascot">
            <MoleMascot size={168} />
          </div>
        </div>
      </div>
    </section>
  );
}
