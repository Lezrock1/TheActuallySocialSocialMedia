export default function CameraPreparing() {
  return (
    <div role="status" aria-label="Preparing camera" className="camera-preparing pointer-events-none absolute inset-0 grid place-items-center">
      <span aria-hidden="true" className="h-8 w-8 animate-spin rounded-full border-2 border-white/70 border-t-transparent motion-reduce:animate-none" />
    </div>
  );
}
