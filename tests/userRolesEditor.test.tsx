import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { UserRolesEditor } from "../app/components/UserRolesEditor";

// No queries or mutations run during server rendering; this does not connect to Convex.
function render(props: Parameters<typeof UserRolesEditor>[0]) {
  const client = new ConvexReactClient("https://test.convex.cloud");
  return renderToStaticMarkup(createElement(ConvexProvider, { client, children: createElement(UserRolesEditor, props) }));
}

test("the internal role selector offers user/admin and never super_admin", () => {
  const html = render({ kind: "internal", userId: "internal" as any });
  assert.match(html, /<option value="user"/);
  assert.match(html, /<option value="admin"/);
  assert.match(html, /<option value="" disabled="" selected="">Seleccionar rol<\/option>/);
  assert.doesNotMatch(html, /<option value="super_admin"/);
  assert.doesNotMatch(html, /<section|Roles del usuario|Rol de trabajo|Guardar roles/);
});

test("an explicitly saved user role stays selected instead of the placeholder", () => {
  const html = render({ kind: "internal", userId: "internal" as any, platformRole: "user" });
  assert.match(html, /<option value="user" selected="">Usuario<\/option>/);
  assert.doesNotMatch(html, /<option value=""[^>]*selected/);
});

test("another super_admin's level is a read-only label, not a field or a selector", () => {
  const html = render({ kind: "internal", userId: "super" as any, platformRole: "super_admin" });
  assert.match(html, /<span[^>]*>Super admin<\/span>/);
  assert.doesNotMatch(html, /<select|<input/);
});

test("external coordinator settings never display administration levels", () => {
  const html = render({ kind: "external", approvedExternalUserId: "external" as any, isCoordinator: true });
  assert.match(html, /Coordinador externo/);
  assert.match(html, /Roles del usuario/);
  assert.match(html, /Guardar roles/);
  assert.doesNotMatch(html, /Nivel de administración|Rol de trabajo/);
  // The only selector is the piece role; never an administration level or Delivery.
  assert.match(html, /<option value="pieceReview"/);
  assert.doesNotMatch(html, /<option value="(user|admin|super_admin|delivery)"/);
});

test("the internal role selector offers the Delivery role", () => {
  const html = render({ kind: "internal", userId: "internal" as any });
  assert.match(html, /<option value="delivery">Delivery<\/option>/);
});

test("a saved Delivery role stays selected and explains its restriction", () => {
  const html = render({ kind: "internal", userId: "internal" as any, platformRole: "delivery" });
  assert.match(html, /<option value="delivery" selected="">Delivery<\/option>/);
  assert.match(html, /Solo usa QA Visual/);
});
