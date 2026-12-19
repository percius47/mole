import { GITHUB_URL } from "../copy";

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="mole-wrap site-footer-inner">
        <p>MIT licensed. Copyright 2026 Prashant Singh Chauhan.</p>
        <p>
          <a href={GITHUB_URL}>GitHub</a>
        </p>
        <p>Not affiliated with Arize AI.</p>
      </div>
    </footer>
  );
}
