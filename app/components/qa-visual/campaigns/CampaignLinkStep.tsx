"use client";

import type { RefObject } from "react";
import { FileSpreadsheet, FileText, Images, Link2 } from "lucide-react";
import {
  ClientPicker,
  type ClientChoice,
  type ClientOptions,
} from "./ClientPicker";

export function CampaignLinkStep({
  clientOptions,
  clientChoice,
  onClientChange,
  url,
  inputRef,
  readOnly,
  disabled,
  onUrlChange,
}: {
  clientOptions: ClientOptions | undefined;
  clientChoice: ClientChoice;
  onClientChange: (next: ClientChoice) => void;
  url: string;
  inputRef: RefObject<HTMLInputElement | null>;
  readOnly: boolean;
  disabled: boolean;
  onUrlChange: (nextUrl: string) => void;
}) {
  return (
    <div className="qc-link-step">
      <div>
        <div className="qc-client-step">
          <ClientPicker
            options={clientOptions}
            value={clientChoice}
            onChange={onClientChange}
            disabled={disabled}
          />
        </div>
        <label className="qc-label" htmlFor="qa-drive-folder">
          Enlace de la carpeta de Drive
        </label>
        <div className="qc-url-field">
          <Link2 size={14} aria-hidden />
          <input
            ref={inputRef}
            id="qa-drive-folder"
            type="url"
            required
            maxLength={2048}
            value={url}
            readOnly={readOnly}
            onChange={(event) => onUrlChange(event.target.value)}
            placeholder="https://drive.google.com/drive/folders/…"
          />
        </div>
      </div>
      <aside
        className="qc-guide"
        aria-label="Qué tiene que tener la carpeta"
      >
        <h3>Qué tiene que tener la carpeta</h3>
        <ol>
          <li>
            <span className="qc-guide-icon">
              <FileSpreadsheet size={15} aria-hidden />
            </span>
            <div>
              <b>RECURSOS</b>
              <span>La matriz del cliente en .xlsx.</span>
            </div>
          </li>
          <li>
            <span className="qc-guide-icon">
              <FileText size={15} aria-hidden />
            </span>
            <div>
              <b>EDITABLES</b>
              <span>El CSV de producción, con cualquier nombre.</span>
            </div>
          </li>
          <li>
            <span className="qc-guide-icon">
              <Images size={15} aria-hidden />
            </span>
            <div>
              <b>DESPLIEGUE o VISUALES</b>
              <span>
                Las piezas en PNG o JPEG (también recorre subcarpetas como
                OFFLINE y ONLINE).
              </span>
            </div>
          </li>
          <li>
            <span className="qc-guide-icon">
              <FileText size={15} aria-hidden />
            </span>
            <div>
              <b>COPIES · opcional</b>
              <span>
                El documento de copies (.docx). Sus textos se cargan en la
                columna COPY del CSV.
              </span>
            </div>
          </li>
        </ol>
        <p>
          Si las carpetas tienen otros nombres, en el paso siguiente podés
          elegir cada una. La matriz del cliente nunca se modifica.
        </p>
      </aside>
    </div>
  );
}
