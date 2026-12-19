import { useMemo, useState } from "react";
import {
  Button,
  MoleCharacter,
  TerminalPill,
  TunnelCrossSection,
  type MoleCharacterState,
  type TunnelLayerId,
} from "@mole/design-system";
import { GITHUB_URL, HERO } from "../copy";

const LAYER_POSE: Record<TunnelLayerId, MoleCharacterState> = {
  app: "idle",
  init: "digging",
  otlp: "scanning",
  waterfall: "scanning",
  insights: "found",
};

export function Hero() {
  const [layer, setLayer] = useState<TunnelLayerId>("otlp");
  const pose = useMemo(() => LAYER_POSE[layer], [layer]);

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
          <TunnelCrossSection
            activeLayer={layer}
            progress={0.55}
            className="hero-tunnel"
            onSelect={setLayer}
          />
          <div className="hero-mascot">
            <MoleCharacter state={pose} size={176} title="Mole mascot" />
          </div>
        </div>
      </div>
    </section>
  );
}
