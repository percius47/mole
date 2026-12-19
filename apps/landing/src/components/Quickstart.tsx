import { useState } from "react";
import { SectionHeading, TerminalPill } from "@mole/design-system";
import { AWS_CFN, AWS_DOCKER, LOCAL_COMMANDS } from "../copy";

export function Quickstart() {
  const [tab, setTab] = useState<"local" | "aws">("local");

  return (
    <section className="section" id="quickstart">
      <div className="mole-wrap">
        <SectionHeading eyebrow="Quickstart" title="Start on a laptop. Keep watching on AWS.">
          Manage deterministic rules anytime with mole trigger list | add | run.
        </SectionHeading>
        <div className="qs-tabs" role="tablist" aria-label="Quickstart">
          <button type="button" role="tab" aria-selected={tab === "local"} className={tab === "local" ? "is-active" : ""} onClick={() => setTab("local")}>
            Run Locally
          </button>
          <button type="button" role="tab" aria-selected={tab === "aws"} className={tab === "aws" ? "is-active" : ""} onClick={() => setTab("aws")}>
            Self-Host on AWS
          </button>
        </div>

        {tab === "local" ? (
          <div className="qs-panel mole-card">
            <p className="mole-muted">
              Five commands after you have the CLI. From a GitHub clone, install with npm and start with npx tsx src/cli/index.ts start, then use mole start after build.
            </p>
            <pre className="qs-code">{LOCAL_COMMANDS}</pre>
            <TerminalPill command="mole start" />
          </div>
        ) : (
          <div className="qs-panel mole-card" id="aws">
            <p>
              Run with Docker (Bearer auth via MOLE_API_KEY, retention, and environment tagging). The kit also ships docker-compose.yml and deploy/aws/deploy-ec2.sh.
            </p>
            <pre className="qs-code">{AWS_DOCKER}</pre>
            <p>Or launch the EC2 stack via the included CloudFormation template:</p>
            <pre className="qs-code">{AWS_CFN}</pre>
            <p className="mole-muted">
              Point prod, staging, and dev services at your AWS endpoint with standard OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer &lt;token&gt;".
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
