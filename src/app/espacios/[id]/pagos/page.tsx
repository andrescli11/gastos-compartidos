import { notFound } from "next/navigation";
import SpaceSurface from "@/components/space-surface";
import { isSpaceId } from "@/server/space-scope";

export const dynamic = "force-dynamic";
export default async function SpacePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isSpaceId(id)) notFound();
  return <SpaceSurface id={id.toLowerCase()} mode="payments" />;
}
