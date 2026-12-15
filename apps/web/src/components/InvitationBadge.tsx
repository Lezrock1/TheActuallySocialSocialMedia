export default function InvitationBadge({ className = "" }: { className?: string }) {
  return (
    <svg role="img" aria-label="Joined by invitation" viewBox="0 0 20 20" fill="none"
      className={`inline-block h-[1em] w-[1em] shrink-0 align-[-0.13em] ${className}`}>
      <title>Joined by invitation</title>
      <circle cx="10" cy="10" r="9" fill="#087bd4" />
      <path d="m6.3 10 2.4 2.4 5-5" stroke="white" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
