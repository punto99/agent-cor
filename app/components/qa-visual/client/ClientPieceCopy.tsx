"use client";

import { useState } from "react";
import { AlignLeft, Check, Copy } from "lucide-react";

type ClientCopyItem = {
  kind: string;
  text: string;
};

/** Displays the piece's copy in the client review detail panel (read-only). */
export function ClientPieceCopy({
  items = [],
}: {
  /** Optional: a backend deployed before this field existed sends no copy. */
  items?: ClientCopyItem[];
}) {
  const [copied, setCopied] = useState(false);

  if (!items.length) return null;

  const fullText = items
    .map((item) =>
      items.length === 1 && item.kind.toLowerCase() === "copy"
        ? item.text
        : `${item.kind}: ${item.text}`,
    )
    .join("\n\n");

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(fullText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in this context
    }
  }

  return (
    <div className="qa-panel-section">
      <h4 className="qa-cp-copy-head">
        <span>
          <AlignLeft size={12} /> Copy de la pieza
        </span>
        <button
          type="button"
          className="qa-cp-copy-btn"
          onClick={() => void handleCopy()}
          title="Copiar texto"
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          {copied ? "Copiado" : "Copiar"}
        </button>
      </h4>
      <div className="qa-cp-copy">
        {items.map((item, idx) => (
          <div key={`${item.kind}-${idx}`} className="qa-cp-copy-item">
            {!(items.length === 1 && item.kind.toLowerCase() === "copy") && (
              <span className="qa-cp-copy-kind">{item.kind}</span>
            )}
            <p className="qa-cp-copy-text">{item.text}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
