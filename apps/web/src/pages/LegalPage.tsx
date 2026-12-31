import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthContext.js";
import { apiFetch } from "../lib/api.js";
import { btnPrimary, card } from "../lib/ui.js";
import LegalLinks from "../components/LegalLinks.js";
import PageHeader from "../components/PageHeader.js";

interface LegalDetails {
  operator: {
    name: string;
    address: string;
    privacyEmail: string;
    supportEmail: string;
    representative?: string;
    registration?: string;
  } | null;
}

type Section = "privacy" | "community" | "delete" | "imprint";
const titles: Record<Section, string> = {
  privacy: "Privacy",
  community: "Community rules",
  delete: "Delete your InTouch account",
  imprint: "Operator and contact",
};

export default function LegalPage({ section }: { section: Section }) {
  const { user, loading } = useAuth();
  const lookup = useQuery({ queryKey: ["legal-details"], queryFn: () => apiFetch<LegalDetails>("/legal") });
  const operator = lookup.data?.operator;
  const german = navigator.language.startsWith("de");
  const title = german && section === "privacy" ? "Datenschutz" : german && section === "imprint" ? "Impressum und Kontakt" : titles[section];

  return (
    <main className="app-content app-page">
      {user ? <PageHeader title={title} /> : <Link to="/" className="mb-4 inline-flex min-h-11 items-center text-sm font-semibold">InTouch</Link>}
      <article className={`${card} space-y-4 break-words text-sm leading-6`}>
        {!user && <h1 className="page-title">{title}</h1>}
        {section === "privacy" && german && (
          <>
            {operator && <p>Verantwortlich ist {operator.name}, {operator.address}. Für Datenschutzanfragen erreichst du uns unter <a className="underline" href={`mailto:${operator.privacyEmail}`}>{operator.privacyEmail}</a>.</p>}
            <p>Damit dein Konto funktioniert, verarbeiten wir Anmeldedaten, Profil, Verbindungen und die von dir geteilten Inhalte. Deine Sichtbarkeitseinstellungen bestimmen, wer Beiträge und Storys sehen kann. Ein Sitzungscookie hält dich angemeldet. Für diese Funktionen verarbeiten wir die erforderlichen Daten zur Bereitstellung des Dienstes gemäß Art. 6 Abs. 1 lit. b DSGVO.</p>
            <p>Neue Chats und Snaps sind Ende-zu-Ende-verschlüsselt. Für die Zustellung fallen Konto-, Geräte- und Zustelldaten an. Wenn du Inhalt meldest, erhält die Moderation deine Angaben und kann den gemeldeten, für dich sichtbaren Inhalt prüfen. Das dient dem Schutz der Nutzer und der Sicherheit des Dienstes gemäß Art. 6 Abs. 1 lit. f DSGVO.</p>
            <p>Wenn du „For You“ aktivierst, speichern wir bis zu 80 direkte Themen- oder Quellenentscheidungen und die letzten 120 Trainingsbewertungen in deinem Konto. Zu jeder Bewertung speichern wir Kennungen für den Beitrag, die Quelle und passende Begriffe oder Themen. So sortieren wir Vorschläge. Deine Bewertungen gehen dabei nicht an die externen Plattformen. Beim Laden externer Vorschaubilder kann dein Browser eine direkte Verbindung zum Anbieter herstellen. „Reset suggestions“ löscht die Bewertungen und Entscheidungen. Ausschalten behält sie. Die Zeit für das Tageslimit erfassen wir getrennt.</p>
            <p>Zur Fehlererkennung messen wir Ladezeiten, Fehler und Wiederholungen. Die Berichte fassen diese Werte höchstens 30 Tage nach Seite und App-Version zusammen. Benutzernamen, Nachrichteninhalte und private Medien-URLs gehören nicht zu den Berichten. Die technische Verarbeitung dient dem zuverlässigen Betrieb gemäß Art. 6 Abs. 1 lit. f DSGVO.</p>
            <p>Hosting- und Speicheranbieter verarbeiten Daten zur Bereitstellung des Dienstes. Bei optionalen externen Feeds, KI-Funktionen und Push-Nachrichten werden die für die Funktion erforderlichen Angaben an den jeweiligen Dienst übertragen. In den KI-Einstellungen siehst du den aktiven Anbieter. Je nach Anbieter können Daten außerhalb der EU verarbeitet werden. Auskunft über die konkret eingesetzten Dienste und die Übermittlungsgrundlagen erhältst du über den Datenschutzkontakt.</p>
            <p>Storys und Snaps laufen nach 24 Stunden ab. Konto- und Profildaten bleiben bis zur Löschung gespeichert. In den <Link className="underline" to={user ? "/settings/account" : "/login"}>Kontoeinstellungen</Link> kannst du Daten berichtigen, exportieren und löschen. Die <Link className="underline" to="/delete-account">Seite zur Kontolöschung</Link> erklärt auch den Zugang im Browser.</p>
            <p>Du kannst Auskunft, Berichtigung, Löschung, Einschränkung und Datenübertragbarkeit verlangen und bestimmten Verarbeitungen widersprechen. Du hast ein Beschwerderecht bei einer Datenschutzaufsichtsbehörde, etwa der LDI Nordrhein-Westfalen.</p>
          </>
        )}
        {section === "privacy" && !german && (
          <>
            <p>InTouch stores the account, profile and connection details you enter so you can sign in and choose who can see your posts and stories. We save the content you share and use a session cookie to keep you signed in.</p>
            <p>New chat messages, Snaps and the audio and video in calls and Live Rooms are end-to-end encrypted. The service processes account, delivery and call details such as who joined and when. A call may reveal your network address to other participants and the connection service. Optional push notifications use a separate device key or show a generic alert. The moderation team reviews the information you send with a report and relevant reported content that was visible to you.</p>
            <p>When you use external feeds, AI assistance or notifications, InTouch sends the information needed for that request to the source, AI provider or browser push service. Your AI settings show the selected provider.</p>
            <p>If you enable For You, we keep up to 80 topic or source choices and the last 120 training ratings in your account. Each rating includes identifiers for the post, creator and relevant terms or topics. We use them to order recommendations and do not send your ratings to external platforms. Loading external previews may connect your browser directly to the provider. Reset suggestions clears your choices and ratings. Turning For You off keeps them. We count time for your daily limit separately.</p>
            <p>To monitor reliability, InTouch groups performance and error counts by page type and app release for up to 30 days. Those reports contain no account identifier, message text or private media URL.</p>
            <p>You can correct your account details, download your data or delete your account in <Link className="underline" to={user ? "/settings/account" : "/login"}>Account settings</Link>. See <Link className="underline" to="/delete-account">account deletion</Link> for the steps. You can also contact the operator about access, correction, erasure, restriction, portability or objection, or complain to your local data protection authority.</p>
            {operator && <p>Data protection enquiries to {operator.name} at <a className="underline" href={`mailto:${operator.privacyEmail}`}>{operator.privacyEmail}</a>.</p>}
          </>
        )}
        {section === "community" && (
          <>
            <p>InTouch is for people aged 16 and over.</p>
            <p>Respect other people’s safety and privacy. Threats, harassment, exploitation, hate, impersonation, scams, spam, sharing private material without permission and infringement of others’ rights are prohibited.</p>
            <p>Use Report on a profile, post, comment or Story. You can also block an account from its profile. Track your reports in <Link className="underline" to={user ? "/settings/reports" : "/login"}>Reports</Link>.</p>
            <p>Moderators can remove content and issue warnings. If you think a decision is wrong, contact support with the case ID and explain why.</p>
            {operator && <a className="underline" href={`mailto:${operator.supportEmail}`}>{operator.supportEmail}</a>}
          </>
        )}
        {section === "delete" && (
          <>
            <p>Sign in on this website, open Account settings and select <strong>Delete my account</strong>. Confirm with your current password. You can download your data first from the same page.</p>
            <p>Deleting your account removes your profile and content stored by InTouch. Copies already saved by other people remain on their devices.</p>
            {!loading && <Link className={`${btnPrimary} inline-flex`} to={user ? "/settings/account#delete-account" : "/login?next=delete-account"}>
              {user ? "Open account deletion" : "Sign in to delete your account"}
            </Link>}
            {operator && <p>If you can’t sign in, send a deletion request to <a className="underline" href={`mailto:${operator.privacyEmail}?subject=InTouch%20account%20deletion`}>{operator.privacyEmail}</a> from your account email. Leave out your password.</p>}
          </>
        )}
        {section === "imprint" && operator && (
          <address className="not-italic">
            <p className="font-semibold">{operator.name}</p>
            <p className="whitespace-pre-line">{operator.address}</p>
            {operator.representative && <p>Represented by {operator.representative}</p>}
            {operator.registration && <p>{operator.registration}</p>}
            <a className="underline" href={`mailto:${operator.supportEmail}`}>{operator.supportEmail}</a>
          </address>
        )}
        {(section === "imprint" || section === "privacy") && !operator && (
          lookup.isError
            ? <p role="alert">Could not load operator details. <button className="underline" type="button" onClick={() => void lookup.refetch()}>Try again</button></p>
            : <p role="status">{lookup.isPending ? "Loading operator details…" : "Operator details are pending."}</p>
        )}
      </article>
      <LegalLinks />
    </main>
  );
}
