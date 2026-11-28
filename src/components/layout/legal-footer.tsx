"use client";

import { useLocale, useTranslations } from "next-intl";

import { LEGAL_OWNER, LEGAL_OWNER_TAX_ID, legalUrl, type LegalPage } from "@/lib/legal";
import { cn } from "@/lib/utils";

const LINKS: LegalPage[] = ["privacy", "terms", "dataDeletion"];

/** Owner line + privacy / terms / data deletion links (auth pages). */
export function LegalFooter({ className }: { className?: string }) {
  const t = useTranslations("LegalFooter");
  const locale = useLocale();
  return (
    <footer
      className={cn(
        "flex flex-col items-center gap-1 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-center text-xs text-muted-foreground",
        className,
      )}
    >
      <p>{t("owner", { owner: LEGAL_OWNER, taxId: LEGAL_OWNER_TAX_ID })}</p>
      <nav aria-label={t("label")} className="flex flex-wrap justify-center gap-x-3 gap-y-1">
        {LINKS.map((page) => (
          <a
            key={page}
            href={legalUrl(page, locale)}
            target="_blank"
            rel="noopener noreferrer"
            className="underline-offset-2 hover:text-foreground hover:underline"
          >
            {t(page)}
          </a>
        ))}
      </nav>
    </footer>
  );
}
