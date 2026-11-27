import { DocumentDetail } from '../../../components/DocumentDetail';

export default async function DocumentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const { v } = await searchParams;
  const raw = Array.isArray(v) ? v[0] : v;
  const requestedVersion = raw && /^[1-9]\d*$/.test(raw) ? Number(raw) : null;
  return <DocumentDetail id={id} requestedVersion={requestedVersion} />;
}
