import type { ReactNode } from "react";
import { ClientShell } from "@/app/components/qa-visual/client/ClientShell";
import "@/app/components/qa-visual/review.css";
import "@/app/components/qa-visual/gallery.css";

/** Client portal (§23.6): external users review what the agency sent them. */
export default function ReviewsLayout({ children }: { children: ReactNode }) {
  return <ClientShell>{children}</ClientShell>;
}
