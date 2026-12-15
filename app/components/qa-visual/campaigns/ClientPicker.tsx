import { useEffect, useId } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Building2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";

export type ClientOptions = FunctionReturnType<
  typeof api.qaVisual.campaigns.clientOptions
>;
export type ClientChoice = { clientId?: string; brandId?: string };

/** The client of a new campaign, ready to send; undefined while the choice is incomplete. */
export function chosenClient(
  choice: ClientChoice,
  options: ClientOptions | undefined,
) {
  const client = options?.find((c) => c.id === choice.clientId);
  if (!client) return undefined;
  // Someone assigned only to some brands must choose one of them.
  if (!client.wholeClient && !choice.brandId) return undefined;
  return {
    clientId: client.id,
    ...(choice.brandId
      ? { brandId: choice.brandId as Id<"clientBrands"> }
      : {}),
  };
}

/**
 * Client (and brand) of a new campaign. It is required and cannot be changed afterwards.
 * With a single client available it is chosen automatically.
 */
export function ClientPicker({
  options,
  value,
  onChange,
  disabled,
}: {
  options: ClientOptions | undefined;
  value: ClientChoice;
  onChange: (next: ClientChoice) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const client = options?.find((c) => c.id === value.clientId);
  const brands = useQuery(
    api.qaVisual.campaigns.clientBrands,
    client ? { clientId: client.id } : "skip",
  );

  useEffect(() => {
    if (options?.length === 1 && !value.clientId)
      onChange({ clientId: options[0].id });
    // `onChange` is a state setter wrapper.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, value.clientId]);

  useEffect(() => {
    if (client && !client.wholeClient && brands?.length === 1 && !value.brandId)
      onChange({ clientId: client.id, brandId: brands[0].id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, brands, value.brandId]);

  if (options && options.length === 0)
    return (
      <div className="qc-callout warning" role="alert">
        <Building2 size={16} aria-hidden />
        <p>
          No tenés clientes asignados. Pedile a un administrador que te asigne
          al menos un cliente en Usuarios para poder crear campañas.
        </p>
      </div>
    );

  // Most clients have no brands: the brand field only appears for a client that has them.
  const hasBrands = Boolean(client) && (brands?.length ?? 0) > 0;
  return (
    <div className={`qc-client-picker${hasBrands ? "" : " single"}`}>
      <div>
        <label className="qc-label" htmlFor={`${id}-client`}>
          Cliente
        </label>
        <select
          id={`${id}-client`}
          className="qc-client-select"
          required
          value={value.clientId ?? ""}
          disabled={disabled || !options}
          onChange={(event) =>
            onChange({ clientId: event.target.value || undefined })
          }
        >
          <option value="">
            {options ? "Elegir un cliente…" : "Cargando clientes…"}
          </option>
          {(options ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
      {hasBrands && (
        <div>
          <label className="qc-label" htmlFor={`${id}-brand`}>
            Marca{" "}
            {client?.wholeClient !== false && (
              <small className="qc-label-note">· opcional</small>
            )}
          </label>
          <select
            id={`${id}-brand`}
            className="qc-client-select"
            required={client?.wholeClient === false}
            value={value.brandId ?? ""}
            disabled={disabled || !client}
            onChange={(event) =>
              onChange({
                clientId: value.clientId,
                brandId: event.target.value || undefined,
              })
            }
          >
            <option value="">
              {client?.wholeClient === false
                ? "Elegir una marca…"
                : "Todo el cliente"}
            </option>
            {(brands ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <p className="qc-client-note">
        El cliente se elige una sola vez: después de crear la campaña no se
        puede cambiar.
      </p>
    </div>
  );
}
