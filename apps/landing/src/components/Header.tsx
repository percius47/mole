import { Button, MoleMascot } from "@mole/design-system";
import { GITHUB_URL } from "../copy";

export function Header() {
  return (
    <header className="site-header">
      <div className="mole-wrap site-header-inner">
        <a className="brand" href="#top">
          <MoleMascot size={36} glowing={false} title="Mole logo" />
          <span>Mole</span>
        </a>
        <nav className="site-nav" aria-label="Primary">
          <a href="#dig">Watch Mole dig</a>
          <a href="#sample">Sample trace</a>
          <a href="#quickstart">Quickstart</a>
          <a href="#pricing">Pricing</a>
          <a href="#faq">FAQ</a>
        </nav>
        <div className="site-header-cta">
          <Button variant="ghost" onClick={() => window.open(GITHUB_URL, "_blank", "noopener,noreferrer")}>
            GitHub
          </Button>
        </div>
      </div>
    </header>
  );
}
