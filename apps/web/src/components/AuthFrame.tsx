import type { ReactNode } from "react";
import BrandMark from "./BrandMark.js";

export default function AuthFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="auth-screen">
      <section className="auth-panel" aria-labelledby="auth-heading">
        <BrandMark />
        <h1 id="auth-heading" className="page-title auth-heading">{title}</h1>
        {children}
      </section>
    </main>
  );
}
