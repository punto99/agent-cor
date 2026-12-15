"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";

export type CopyBlockOption = {
  blockKey: string;
  heading: string;
  product?: string;
  moment?: string;
  platform?: string;
  channel?: string;
  itemCount: number;
};

function normalizeQuery(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim();
}

export function CopyBlockSelector({
  blocks,
  value,
  disabled,
  onChange,
}: {
  blocks: CopyBlockOption[];
  value: string;
  disabled?: boolean;
  onChange: (blockKey: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = useMemo(
    () => blocks.find((b) => b.blockKey === value) ?? null,
    [blocks, value],
  );

  const filtered = useMemo(() => {
    const terms = normalizeQuery(query).split(/\s+/).filter(Boolean);
    if (!terms.length) return blocks;
    return blocks.filter((b) => {
      const haystack = normalizeQuery(
        [b.heading, b.product, b.moment, b.platform, b.channel]
          .filter(Boolean)
          .join(" "),
      );
      return terms.every((t) => haystack.includes(t));
    });
  }, [blocks, query]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();

    function handleClickOutside(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  function handleSelect(blockKey: string) {
    setOpen(false);
    setQuery("");
    if (blockKey !== value) {
      onChange(blockKey);
    }
  }

  return (
    <div ref={containerRef} style={{ position: "relative" }}>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 8,
          textAlign: "left",
          fontSize: 12,
          lineHeight: 1.35,
          padding: "7px 9px",
          borderRadius: 7,
          border: `1px solid ${open ? "var(--primary-medium, rgba(129, 140, 248, 0.55))" : "var(--line, rgba(148, 163, 184, 0.35))"}`,
          background: "var(--surface-muted, rgba(148, 163, 184, 0.06))",
          color: "var(--text, inherit)",
          transition: "border-color 0.15s, background 0.15s",
        }}
      >
        <span
          style={{
            flex: 1,
            minWidth: 0,
            whiteSpace: "normal",
            wordBreak: "break-word",
            opacity: selected ? 1 : 0.7,
          }}
        >
          {selected ? (
            <>
              {selected.heading}
              {selected.moment ? ` · ${selected.moment}` : ""}
            </>
          ) : (
            "Sin copy vinculado"
          )}
        </span>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            flexShrink: 0,
            marginTop: 1,
          }}
        >
          {selected && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                padding: "1px 6px",
                borderRadius: 999,
                background: "var(--primary-soft, rgba(99, 102, 241, 0.16))",
                color: "var(--primary-color, #818cf8)",
              }}
            >
              {selected.itemCount}
            </span>
          )}
          <ChevronDown
            size={14}
            style={{
              opacity: 0.7,
              transform: open ? "rotate(180deg)" : "none",
              transition: "transform 0.15s",
            }}
          />
        </span>
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Bloques de copy"
          style={{
            position: "absolute",
            top: "calc(100% + 5px)",
            left: 0,
            right: 0,
            zIndex: 35,
            borderRadius: 8,
            border: "1px solid var(--line, rgba(148, 163, 184, 0.3))",
            background: "var(--surface, #191f2d)",
            boxShadow: "var(--shadow, 0 12px 32px rgba(0, 0, 0, 0.35))",
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
          }}
        >
          {/* Search input */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "7px 9px",
              borderBottom: "1px solid var(--line, rgba(148, 163, 184, 0.25))",
              background: "var(--surface-muted, rgba(148, 163, 184, 0.05))",
            }}
          >
            <Search size={13} style={{ opacity: 0.6, flexShrink: 0 }} />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar por producto, medio, canal…"
              aria-label="Buscar bloque de copy"
              style={{
                flex: 1,
                minWidth: 0,
                fontSize: 12,
                border: 0,
                background: "transparent",
                color: "var(--text, inherit)",
                padding: 0,
              }}
            />
            {query && (
              <button
                type="button"
                aria-label="Limpiar búsqueda"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  padding: 2,
                  opacity: 0.65,
                }}
              >
                <X size={12} />
              </button>
            )}
          </div>

          {query.trim() && (
            <div
              style={{
                fontSize: 10.5,
                padding: "4px 10px",
                color: "var(--subtle, #7f8ba1)",
                borderBottom:
                  "1px solid var(--line, rgba(148, 163, 184, 0.15))",
              }}
            >
              {filtered.length === 0
                ? "Sin coincidencias"
                : `${filtered.length} de ${blocks.length} bloques`}
            </div>
          )}

          {/* Scrollable compact options list */}
          <div
            style={{
              maxHeight: 240,
              overflowY: "auto",
              padding: 4,
              display: "flex",
              flexDirection: "column",
              gap: 2,
            }}
          >
            {!query.trim() && (
              <button
                type="button"
                role="option"
                aria-selected={value === ""}
                onClick={() => handleSelect("")}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  textAlign: "left",
                  fontSize: 11.5,
                  padding: "6px 8px",
                  borderRadius: 6,
                  color: "var(--muted-text, #9ca9bf)",
                  background:
                    value === ""
                      ? "var(--primary-soft, rgba(99, 102, 241, 0.16))"
                      : "transparent",
                }}
              >
                <span>Sin copy vinculado</span>
                {value === "" && (
                  <Check
                    size={13}
                    style={{ color: "var(--primary-color, #818cf8)" }}
                  />
                )}
              </button>
            )}

            {filtered.map((b) => {
              const isSelected = b.blockKey === value;
              return (
                <button
                  key={b.blockKey}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => handleSelect(b.blockKey)}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "flex-start",
                    justifyContent: "space-between",
                    gap: 8,
                    textAlign: "left",
                    fontSize: 11.5,
                    lineHeight: 1.35,
                    padding: "6px 8px",
                    borderRadius: 6,
                    color: isSelected
                      ? "var(--text, inherit)"
                      : "var(--text, inherit)",
                    fontWeight: isSelected ? 600 : 400,
                    background: isSelected
                      ? "var(--primary-soft, rgba(99, 102, 241, 0.18))"
                      : "transparent",
                    transition: "background 0.12s",
                  }}
                  onMouseEnter={(e) => {
                    if (!isSelected) {
                      e.currentTarget.style.background =
                        "var(--surface-hover, rgba(148, 163, 184, 0.1))";
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (!isSelected) {
                      e.currentTarget.style.background = "transparent";
                    }
                  }}
                >
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      whiteSpace: "normal",
                      wordBreak: "break-word",
                    }}
                  >
                    {b.heading}
                    {b.moment ? ` · ${b.moment}` : ""}
                  </span>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      flexShrink: 0,
                      marginTop: 1,
                    }}
                  >
                    <span
                      style={{
                        fontSize: 10,
                        padding: "1px 5px",
                        borderRadius: 999,
                        background: isSelected
                          ? "var(--surface, rgba(0, 0, 0, 0.2))"
                          : "var(--surface-muted, rgba(148, 163, 184, 0.14))",
                        color: isSelected
                          ? "var(--primary-color, #818cf8)"
                          : "var(--subtle, #7f8ba1)",
                      }}
                    >
                      {b.itemCount}
                    </span>
                    {isSelected && (
                      <Check
                        size={13}
                        style={{ color: "var(--primary-color, #818cf8)" }}
                      />
                    )}
                  </span>
                </button>
              );
            })}

            {filtered.length === 0 && (
              <div
                style={{
                  padding: "14px 10px",
                  textAlign: "center",
                  fontSize: 11.5,
                  color: "var(--subtle, #7f8ba1)",
                }}
              >
                No se encontraron bloques para «{query.trim()}».
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
