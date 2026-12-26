import type { Space } from "./spaces-home";

const tripId = "00000000-0000-4000-8000-000000000001";
const side = 256;

/** Decorative: the space name is always written next to it. */
export function SpaceImage({
  space,
  className = "",
}: {
  space?: Pick<Space, "id" | "name" | "image">;
  className?: string;
}) {
  const source =
    !space || space.id === tripId
      ? "/images/yacolino-256.jpg"
      : space.image
        ? `/api/spaces?image=${space.id}&v=${space.image}`
        : null;
  return source ? (
    // Already reduced; the optimizer must not cache private images.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={source}
      alt=""
      width={side}
      height={side}
      className={`space-image ${className}`}
    />
  ) : (
    <span className={`space-image ${className}`} aria-hidden="true">
      {Array.from(space!.name.trim())[0]?.toLocaleUpperCase("es")}
    </span>
  );
}

/** Centre crop, reduced on the device. Re-encoding also drops photo metadata such as location. */
export async function reduceImage(file: File) {
  try {
    const picture = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = side;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, side, side);
    const cut = Math.min(picture.width, picture.height);
    context.drawImage(
      picture,
      (picture.width - cut) / 2,
      (picture.height - cut) / 2,
      cut,
      cut,
      0,
      0,
      side,
      side,
    );
    picture.close();
    const url = canvas.toDataURL("image/jpeg", 0.8);
    if (!url.startsWith("data:image/jpeg;base64,")) throw new Error();
    return url.slice(url.indexOf(",") + 1);
  } catch {
    throw new Error("No se pudo leer la imagen. Usa un archivo JPG o PNG.");
  }
}
