/**
 * AboutSection Component
 *
 * The About surface (OM-17 rebrand): app name + version, the TeamBotics
 * credit, the upstream credit and the license note, as a card in the App
 * settings area alongside Appearance / Providers / Session Resume.
 *
 * Omnibotics is a TeamBotics fork of Omnilogue (MIT). Upstream's copyright
 * and license stay intact — the LICENSE file ships with the app — and the
 * origin repo is linked through the app's external-link opener, never a
 * raw anchor.
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ChevronDown, ChevronRight, ExternalLink, Info } from "lucide-react";
import { APP_NAME, ORIGIN_REPO_URL } from "@/constants/brand";
import { isTauri, openExternalUrl } from "@/utils/platform";

interface AboutSectionProps {
  isExpanded: boolean;
  onToggle: (open: boolean) => void;
}

export function AboutSection({ isExpanded, onToggle }: AboutSectionProps) {
  const { t } = useTranslation();

  return (
    <Collapsible open={isExpanded} onOpenChange={onToggle} className="w-full">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="flex items-center justify-between w-full p-4 text-left hover:bg-muted/30 transition-colors"
        >
          <div className="flex items-center gap-2">
            <Info className="h-4 w-4 text-primary shrink-0" />
            <div>
              <h3 className="text-body font-medium text-foreground">
                {t("settings.about.title", "About")}
              </h3>
              <p className="text-list text-muted-foreground">
                {t(
                  "settings.about.description",
                  "Version, credits and license for this build."
                )}
              </p>
            </div>
          </div>
          {isExpanded ? (
            <ChevronDown className="h-4 w-4 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 text-muted-foreground" />
          )}
        </button>
      </CollapsibleTrigger>

      <CollapsibleContent>
        <AboutDetails />
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The credits block. Split from the section shell so the version lookup
 * only runs once the section is opened (the collapsible content is
 * unmounted while closed) — the same split AppearanceSection uses.
 */
function AboutDetails() {
  const { t } = useTranslation();
  const [version, setVersion] = useState<string | null>(null);

  // The bundle version, the way useUpdater reads it (Tauri only; the
  // WebUI build has no bundle version to show).
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    import("@tauri-apps/api/app")
      .then(({ getVersion }) => getVersion())
      .then((value) => {
        if (!cancelled) setVersion(value);
      })
      .catch(() => {
        /* the version line is decorative; the credits are the content */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="p-4 pt-0 space-y-3 border-t border-border">
      <p className="text-body">
        <span className="font-semibold text-foreground">{APP_NAME}</span>
        {version && (
          <span className="text-muted-foreground"> · v{version}</span>
        )}
      </p>
      <p className="text-list text-foreground">
        {t("settings.about.builtBy", "Built and maintained by TeamBotics.")}
      </p>
      <p className="text-list text-muted-foreground">
        {t(
          "settings.about.forkNote",
          "Omnibotics is a fork of Omnilogue, the open-source project created by jhlee0409."
        )}{" "}
        <button
          type="button"
          onClick={() => void openExternalUrl(ORIGIN_REPO_URL)}
          className="inline-flex items-center gap-1 text-foreground underline-offset-2 transition-colors hover:text-primary hover:underline"
        >
          {t("settings.about.viewOrigin", "Omnilogue on GitHub")}
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </p>
      <p className="text-list text-muted-foreground">
        {t(
          "settings.about.licenseNote",
          "Released under the MIT License. Omnilogue is © its original authors, and the full license text is included with this app in the LICENSE file."
        )}
      </p>
    </div>
  );
}
