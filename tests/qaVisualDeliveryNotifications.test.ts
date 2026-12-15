import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deliveryNotificationEmail } from "../convex/qaVisual/model/deliveryNotifications";

describe("qaVisual/model/deliveryNotifications", () => {
  it("builds Round 1 email announcing a new campaign to review", () => {
    const email = deliveryNotificationEmail({
      from: "Punto99 <digital@pto99.com>",
      to: "cliente@ejemplo.com",
      baseUrl: "https://app.ejemplo.com",
      campaignId: "camp_123",
      campaignName: "KFC Avengers",
      roundNumber: 1,
      pieceCount: 12,
      agencyLabel: "PTO99",
      message: "Listo para revisión inicial",
    });

    assert.equal(email.subject, "Nueva campaña para revisar: KFC Avengers");
    assert.deepEqual(email.to, ["cliente@ejemplo.com"]);
    assert.match(email.text, /publicó una nueva campaña para tu revisión/);
    assert.match(email.text, /Ronda 1 · 12 piezas listas para revisar/);
    assert.match(email.text, /https:\/\/app\.ejemplo\.com\/workspace\/reviews\/camp_123/);
    assert.match(email.html, /Nueva campaña para revisar/);
    assert.match(email.html, /Listo para revisión inicial/);
  });

  it("builds Round 2+ email announcing novedades en la campaña", () => {
    const email = deliveryNotificationEmail({
      from: "Punto99 <digital@pto99.com>",
      to: "cliente@ejemplo.com",
      baseUrl: "https://app.ejemplo.com",
      campaignId: "camp_123",
      campaignName: "KFC <Avengers>",
      roundNumber: 2,
      pieceCount: 1,
      agencyLabel: "PTO99",
    });

    assert.equal(email.subject, "Novedades en la campaña: KFC <Avengers>");
    assert.match(email.text, /publicó novedades en la campaña para tu revisión/);
    assert.match(email.text, /Ronda 2 · 1 pieza lista para revisar/);
    assert.match(email.html, /Novedades en la campaña/);
    assert.match(email.html, /KFC &lt;Avengers&gt;/);
  });
});
