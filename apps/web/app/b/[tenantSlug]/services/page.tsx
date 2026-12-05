import { redirect } from 'next/navigation';

/** Services are listed on the business home page. */
export default async function ServicesRedirect({ params }: { params: Promise<{ tenantSlug: string }> }) {
  const { tenantSlug } = await params;
  redirect(`/b/${tenantSlug}`);
}
