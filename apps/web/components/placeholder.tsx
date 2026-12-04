/** Stand-in for a screen that is specified (§11) but not built yet. */
export function Placeholder({ title, spec, phase }: { title: string; spec: string; phase: string }) {
  return (
    <div className="space-y-2">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="max-w-prose text-sm text-muted-foreground">{spec}</p>
      <p className="text-xs text-muted-foreground">Planned for {phase}.</p>
    </div>
  );
}
