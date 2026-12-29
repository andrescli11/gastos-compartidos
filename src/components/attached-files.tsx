"use client";
import { FileTextIcon, XIcon } from "@phosphor-icons/react";
import { createContext, useContext } from "react";
import type { ChatFile } from "@/domain/expense-chat";
import styles from "./expense-chat.module.css";

export type ReadFile = ChatFile & { n: number };
/** The files of the conversation, for the steps that show them. */
export const AttachedFiles = createContext<{
  files: ReadFile[];
  /** Leaves in the conversation an answer given by touching an option. */
  tell: (text: string) => void;
}>({ files: [], tell: () => {} });
export const useAttached = () => useContext(AttachedFiles);

const labels = { image: "", pdf: "PDF", excel: "Excel", text: "Texto" };
export const fileBytes = (file: ChatFile) =>
  Math.ceil((file.data.length * 3) / 4);
/** «foto 8», or the name of a document. */
export const fileLabel = (file: ReadFile) =>
  file.kind === "image" ? `foto ${file.n}` : file.name;

export function Thumbnail({ file }: { file: ChatFile }) {
  return file.kind === "image" ? (
    // eslint-disable-next-line @next/next/no-img-element -- It never leaves the device.
    <img
      className={styles.thumb}
      src={`data:image/jpeg;base64,${file.data}`}
      alt={file.name}
      title={file.name}
    />
  ) : (
    <span className={styles.thumb} title={file.name}>
      <FileTextIcon size={22} aria-hidden="true" />
      <span>{labels[file.kind]}</span>
      <span className={styles.hidden}>{file.name}</span>
    </span>
  );
}
export function Thumbnails({
  files,
  label = "Archivos adjuntos",
  folded,
  disabled,
  onAll,
  onRemove,
}: {
  files: ChatFile[];
  label?: string;
  /** On a phone only the first ones are shown. */
  folded?: boolean;
  disabled?: boolean;
  onAll?: () => void;
  onRemove?: (index: number) => void;
}) {
  const more = folded && files.length > 10;
  return (
    <ul
      className={styles.thumbs}
      aria-label={label}
      data-more={more}
      data-remove={!!onRemove}
    >
      {files.map((file, index) => (
        <li key={index}>
          <Thumbnail file={file} />
          {onRemove ? (
            <button
              type="button"
              className={styles.remove}
              disabled={disabled}
              aria-label={`Quitar archivo ${index + 1}, ${file.name}`}
              onClick={() => onRemove(index)}
            >
              <span>
                <XIcon size={14} weight="bold" aria-hidden="true" />
              </span>
            </button>
          ) : null}
        </li>
      ))}
      {more ? (
        <li className={styles.rest}>
          <button
            type="button"
            aria-label={`Ver los ${files.length} archivos`}
            onClick={onAll}
          >
            +{files.length - 9}
          </button>
        </li>
      ) : null}
    </ul>
  );
}
