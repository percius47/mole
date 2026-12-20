import { useState } from "react";

export function CopyButton(props: {
  text: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type="button"
      className={props.className ?? "ghost-btn copy-btn"}
      onClick={() => void onCopy()}
      title="Copy to clipboard"
    >
      {copied ? "Copied" : (props.label ?? "Copy")}
    </button>
  );
}
