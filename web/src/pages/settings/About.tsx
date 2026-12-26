/** Settings → About (D86): the logo, the version, what Tagmonia is, where it lives, its licence and its sources. */
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { PROJECT_URL } from "../../../../shared/project.ts";
import { api } from "../../api.ts";
import { Logo } from "../../components/Logo.tsx";

const link = (path: string) => `${PROJECT_URL}${path}`;

function Ext({ href, children }: { href: string; children: ComponentChildren }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

export function AboutSection() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    api.health().then((h) => setVersion(h.version), () => setVersion(null));
  }, []);
  const dev = version?.endsWith("-dev");
  return (
    <>
      <section class="tm-card tm-about">
        <Logo />
        <p class="tm-about-version">
          {version
            ? (
              <>
                Version <strong>{version.replace(/-dev$/, "")}</strong>
                {dev && <span class="tm-muted">(development build)</span>}
              </>
            )
            : <span class="tm-muted">Version unknown</span>}
        </p>
        <p class="tm-about-intro">
          A self-hosted web app that identifies your music, merges metadata from several providers with the source of
          every value, writes Picard-compatible tags after you review them, and helps add missing releases to
          MusicBrainz.
        </p>
        <p class="tm-about-links">
          <Ext href={PROJECT_URL}>Project page</Ext>
          <Ext href={link("/releases")}>Release notes</Ext>
          <Ext href={link("#readme")}>Documentation</Ext>
          <Ext href={link(`/blob/${version && !dev ? `v${version}` : "main"}/PRIVACY.md`)}>Privacy</Ext>
          <Ext href={link("/issues")}>Report a problem</Ext>
        </p>
      </section>
      <section class="tm-card">
        <h2>Licence</h2>
        <p class="tm-section-note">
          Tagmonia is free software under the{" "}
          <Ext href={link("/blob/main/LICENSE")}>GNU General Public License v3.0</Ext>. It includes{" "}
          <Ext href="https://github.com/kellnerd/harmony">Harmony</Ext>{" "}
          by David Kellner (MIT) and the Space Grotesk font (SIL Open Font License); see the{" "}
          <Ext href={link("/blob/main/THIRD_PARTY_NOTICES.md")}>third-party notices</Ext>.
        </p>
      </section>
      <section class="tm-card">
        <h2>Sources</h2>
        <p class="tm-section-note">
          Metadata from <Ext href="https://musicbrainz.org">MusicBrainz</Ext>, cover art from the{" "}
          <Ext href="https://coverartarchive.org">Cover Art Archive</Ext>, fingerprints by{" "}
          <Ext href="https://acoustid.org">AcoustID</Ext>, and the providers you switch on in Settings → Providers.
          Tagmonia is not affiliated with any of them; MusicBrainz is run by the non-profit{" "}
          <Ext href="https://metabrainz.org">MetaBrainz Foundation</Ext>, which welcomes support.
        </p>
      </section>
    </>
  );
}
