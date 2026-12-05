import { PageHeader } from './brand';

/** Stand-in for a screen that is not built yet. Removed once every screen is done. */
export function Placeholder({ title, spec }: { title: string; spec: string; phase?: string }) {
  return <PageHeader title={title} description={`${spec} This screen is being built.`} />;
}
