"use client";
import {
  ArrowUpIcon,
  CameraIcon,
  PaperclipIcon,
  WarningIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type ClipboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  CHAT_LIMITS,
  type ChatExpense,
  type ChatFile,
  type ChatMessage,
  type ChatReply,
  type ChatRequest,
} from "@/domain/expense-chat";
import { groupFiles } from "@/domain/file-reading";
import {
  AttachedFiles,
  fileBytes,
  Thumbnails,
  type ReadFile,
} from "./attached-files";
import { ReadingPanel, useFileReading } from "./file-reading";
import styles from "./expense-chat.module.css";

const noticeKey = "gastos-chat-aviso-1";
const noticeEvent = "gastos-chat-aviso";
function subscribe(listener: () => void) {
  window.addEventListener(noticeEvent, listener);
  return () => window.removeEventListener(noticeEvent, listener);
}
function noticeAccepted() {
  try {
    return localStorage.getItem(noticeKey) === "si";
  } catch {
    return false;
  }
}

/** Reduced on the device; re-encoding also drops metadata such as location. */
async function photo(file: File) {
  try {
    const picture = await createImageBitmap(file);
    // The model works with about 1.7 megapixels: more only makes it slower.
    const scale = Math.min(
      1,
      Math.sqrt(1_690_000 / (picture.width * picture.height)),
      4000 / Math.max(picture.width, picture.height),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(picture.width * scale));
    canvas.height = Math.max(1, Math.round(picture.height * scale));
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    const url = canvas.toDataURL("image/jpeg", 0.82);
    if (!url.startsWith("data:image/jpeg;base64,")) throw new Error();
    return url.slice(url.indexOf(",") + 1);
  } catch {
    throw new Error(
      `No se pudo leer ${file.name}. Usa una imagen JPG o PNG, PDF, Excel .xlsx, CSV o TXT.`,
    );
  }
}
function base64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`No se pudo leer ${file.name}.`));
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}
async function readFile(file: File): Promise<ChatFile> {
  const name = (file.name || "imagen").slice(-120);
  const kind = /\.pdf$/i.test(name)
    ? "pdf"
    : /\.xlsx$/i.test(name)
      ? "excel"
      : /\.(csv|txt)$/i.test(name)
        ? "text"
        : "image";
  if (!file.size) throw new Error(`${name} está vacío.`);
  return {
    name,
    kind,
    data: kind === "image" ? await photo(file) : await base64(file),
  };
}
type Notice = { title?: string; text: string };
/** Tenths of a megabyte, rounded up. */
function megabytes(bytes: number) {
  const tenths = Math.ceil((bytes * 10) / (1024 * 1024));
  return `${Math.floor(tenths / 10)}${tenths % 10 ? `.${tenths % 10}` : ""} MB`;
}
/** Files chosen but not read yet, or being read. */
export type ChatStage = "" | "files" | "reading";
export type ChatHandle = {
  attach: (files: File[]) => void;
  /** Asks what to do with what is being read, to leave. */
  stop: () => void;
};

export default function ExpenseChat({
  ref,
  disabled,
  waiting = false,
  personal,
  loose,
  placeholder,
  onSend,
  onRead,
  onFound,
  onStage,
  onClose,
  onTemplate,
  children,
}: {
  /** Lets the manual form hand over a file that is not the template. */
  ref?: Ref<ChatHandle>;
  disabled: boolean;
  /** Only sending has to wait. */
  waiting?: boolean;
  personal: boolean;
  loose: boolean;
  /** What the current step suggests to write. */
  placeholder: string;
  /** Sends the turn together with the current form and applies the drafts. */
  onSend: (turn: Omit<ChatRequest, "drafts">) => Promise<ChatReply>;
  /** One of the requests that read many files: the form does not change. */
  onRead: (turn: ChatRequest, signal: AbortSignal) => Promise<ChatReply>;
  /** Adds what all those requests found. */
  onFound: (
    expenses: ChatExpense[],
    group: ChatReply["group"],
    text: string,
  ) => Promise<void>;
  onStage: (stage: ChatStage) => void;
  /** Leaves after discarding what was being read. */
  onClose: () => void;
  /** Reads the Excel template without AI; null when the file is something else. */
  onTemplate: (file: File) => Promise<string | null>;
  /** The guided steps, once there is something to complete. */
  children?: ReactNode;
}) {
  const accepted = useSyncExternalStore(subscribe, noticeAccepted, () => false);
  const [dismissed, setDismissed] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [files, setFiles] = useState<ChatFile[]>([]);
  /** Files already read: they are not sent again unless something is missing. */
  const [library, setLibrary] = useState<ReadFile[]>([]);
  const last = useRef(0);
  /** All the files chosen, to remove some. */
  const [all, setAll] = useState(false);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"" | "reading" | "thinking">("");
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const locked = disabled || !!busy;
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [messages, busy]);

  const reading = useFileReading(onRead);
  /** The window was closed while reading. */
  const closing = useRef(false);
  const many = files.length > 1;
  const stage: ChatStage = reading.view ? "reading" : many ? "files" : "";
  useEffect(() => onStage(stage), [stage, onStage]);

  async function attach(list: File[]) {
    if (!list.length || locked) return;
    setBusy("reading");
    setError("");
    const found: Notice[] = [];
    let count = files.length;
    let left = 0;
    for (const file of list) {
      try {
        const read = /\.(xlsx|csv)$/i.test(file.name)
          ? await onTemplate(file)
          : null;
        if (read) {
          setMessages((current) => [
            ...current,
            { role: "assistant", text: read },
          ]);
          continue;
        }
        if (count >= CHAT_LIMITS.attached) {
          left++;
          continue;
        }
        const image = !/\.(pdf|xlsx|csv|txt)$/i.test(file.name);
        if (!image && file.size > CHAT_LIMITS.bytes) {
          found.push({
            title: `«${file.name}» pesa ${megabytes(file.size)}.`,
            text: "El máximo por archivo es 3 MB. Prueba con fotos de sus páginas.",
          });
          continue;
        }
        const value = await readFile(file);
        count++;
        setFiles((current) => [...current, value]);
      } catch (cause) {
        found.push({ text: (cause as Error).message });
      }
    }
    if (left)
      found.unshift({
        title:
          left === 1
            ? "Quedó fuera 1 archivo."
            : `Quedaron fuera ${left} archivos.`,
        text: `Se leen hasta ${CHAT_LIMITS.attached} por vez; puedes subir ${left === 1 ? "el otro" : "los otros"} después.`,
      });
    setNotices(found);
    setBusy("");
  }
  useImperativeHandle(ref, () => ({
    attach: (list) => void attach(list),
    stop: () => {
      closing.current = true;
      reading.ask();
    },
  }));
  function picked(event: ChangeEvent<HTMLInputElement>) {
    const list = [...(event.target.files ?? [])];
    event.target.value = "";
    void attach(list);
  }
  /** One request. A file read before is sent again only if it is needed. */
  async function send(history: ChatMessage[], attached: ReadFile[]) {
    const again: ReadFile[] = [];
    for (let round = 0; round < 3; round++) {
      const files = [...attached, ...again];
      const earlier = library
        .filter((file) => !again.includes(file))
        .slice(-CHAT_LIMITS.earlier)
        .map(({ n, name }) => ({ n, name }));
      const { reply, readAgain } = await onSend({
        messages: history.slice(-CHAT_LIMITS.messages),
        files,
        ...(earlier.length ? { earlier } : {}),
      });
      if (!readAgain?.length) return reply;
      let bytes = files.reduce((sum, file) => sum + fileBytes(file), 0);
      for (const file of library) {
        if (!readAgain.includes(file.n) || again.includes(file)) continue;
        bytes += fileBytes(file);
        if (
          attached.length + again.length >= CHAT_LIMITS.files ||
          bytes > CHAT_LIMITS.bytes
        )
          break;
        again.push(file);
      }
      if (attached.length + again.length === files.length) break;
    }
    throw new Error(
      "No pude encontrar ese dato en los archivos. Escríbelo y lo completo.",
    );
  }
  /** Many files are read in several requests and added together. */
  async function readAll(history: ChatMessage[], attached: ReadFile[]) {
    closing.current = false;
    const result = await reading.start(
      attached,
      history.slice(-CHAT_LIMITS.messages),
    );
    if (!result) return null;
    try {
      await onFound(result.expenses, result.group, result.text);
    } catch {
      // What was read is not lost for one failed request.
      await onFound(result.expenses, result.group, result.text);
    }
    return result;
  }
  async function submit() {
    if (locked || waiting || (!text.trim() && !files.length)) return;
    const attached = files.map((file, index) => ({
      ...file,
      n: last.current + index + 1,
    }));
    const typed = text.trim() || "Prepara los gastos de lo que adjunté.";
    const names =
      files.length > CHAT_LIMITS.files
        ? `${files.length} archivos`
        : files.map((file) => file.name).join(", ");
    const message: ChatMessage = {
      role: "user",
      text: (names ? `${typed}\n(Adjunto: ${names})` : typed).slice(
        0,
        CHAT_LIMITS.message,
      ),
    };
    const history = [...messages, message];
    const inGroups =
      groupFiles(
        attached.map((file) => ({ bytes: fileBytes(file) })),
        { files: CHAT_LIMITS.group, bytes: CHAT_LIMITS.bytes },
      ).length > 1;
    setMessages(history);
    setText("");
    setError("");
    setNotices([]);
    setAll(false);
    setBusy("thinking");
    let discarded = false;
    try {
      let reply = "";
      let read = attached;
      if (inGroups) {
        const result = await readAll(history, attached);
        discarded = !result;
        if (result) ({ text: reply, read } = result);
      } else reply = await send(history, attached);
      if (discarded) {
        setMessages(messages);
        setText(text);
      } else {
        setMessages([...history, { role: "assistant", text: reply }]);
        last.current += attached.length;
        setLibrary((current) => [...current, ...read]);
        setFiles([]);
      }
    } catch (cause) {
      // Nothing was applied: give the text back so it can be sent again.
      setMessages(messages);
      setText(text);
      setError((cause as Error).message);
    } finally {
      reading.close();
      setBusy("");
      // On a phone this would open the keyboard over the next question.
      if (!inGroups && window.matchMedia("(pointer: fine)").matches)
        requestAnimationFrame(() => area.current?.focus());
    }
    if (discarded && closing.current) onClose();
  }
  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const list = [...event.clipboardData.files];
    if (!list.length) return;
    event.preventDefault();
    void attach(list);
  };
  const pick = () => input.current?.click();
  const tray = () => {
    const room = CHAT_LIMITS.attached - files.length;
    if (all)
      return (
        <section className={styles.special}>
          <div className={styles.head}>
            <h3>{files.length} archivos</h3>
            {room ? (
              <button
                type="button"
                className={styles.link}
                disabled={locked}
                onClick={pick}
              >
                Agregar más
              </button>
            ) : null}
          </div>
          <p>
            Si una boleta ocupa varias fotos, elígelas seguidas para que se lean
            juntas.
          </p>
          <Thumbnails
            files={files}
            disabled={locked}
            onRemove={(index) => {
              setFiles(files.filter((_, at) => at !== index));
              setNotices([]);
              if (files.length === 2) setAll(false);
            }}
          />
          <button
            type="button"
            className={styles.primary}
            onClick={() => setAll(false)}
          >
            Listo
          </button>
        </section>
      );
    return (
      <div className={styles.tray}>
        <section className={styles.panel}>
          <div className={styles.head}>
            <h3>{files.length} archivos listos</h3>
            <button
              type="button"
              className={styles.link}
              disabled={locked}
              onClick={() => setAll(true)}
            >
              Ver todos
            </button>
          </div>
          <Thumbnails files={files} folded onAll={() => setAll(true)} />
          <div className={styles.head}>
            <span>
              {room ? `Puedes sumar ${room} más` : "Llegaste al máximo"}
            </span>
            {room ? (
              <button
                type="button"
                className={styles.link}
                disabled={locked}
                onClick={pick}
              >
                Agregar más
              </button>
            ) : null}
          </div>
        </section>
        <form
          className={styles.special}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <button
            type="button"
            className={styles.drop}
            disabled={locked}
            onClick={pick}
          >
            <PaperclipIcon size={26} aria-hidden="true" />
            <strong>Arrastra aquí tus archivos</strong>
            <span>
              Fotos, PDF, Excel, CSV o texto. Hasta {CHAT_LIMITS.attached} por
              vez.
            </span>
          </button>
          <label>
            ¿Algo que deba saber? (opcional)
            <textarea
              rows={2}
              placeholder={
                personal
                  ? "Por ejemplo: son de la semana pasada"
                  : "Por ejemplo: pagué yo, entre todos"
              }
              maxLength={CHAT_LIMITS.message - 200}
              value={text}
              disabled={locked}
              onChange={(event) => setText(event.target.value)}
              onPaste={paste}
            />
          </label>
          <button className={styles.primary} disabled={locked || waiting}>
            {busy === "thinking"
              ? `Leyendo los ${files.length} archivos…`
              : `Leer los ${files.length} archivos`}
          </button>
          <p>Nada se guarda hasta que tú lo confirmes.</p>
        </form>
      </div>
    );
  };
  const guiding = !!children;

  return (
    <section
      className={styles.chat}
      data-over={over}
      aria-label="Asistente IA"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        void attach([...event.dataTransfer.files]);
      }}
    >
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : null}
      {notices.length ? (
        <div role="alert" className={styles.notices}>
          {notices.map(({ title, text }, index) => (
            <p key={index} className={styles.warning}>
              <WarningIcon size={20} aria-hidden="true" />
              <span>
                {title ? <strong>{title} </strong> : null}
                {text}
              </span>
            </p>
          ))}
        </div>
      ) : null}
      {!accepted && !dismissed ? (
        <div className={styles.notice}>
          <p>
            El asistente usa DeepSeek, un servicio externo que procesa y guarda
            datos en China. Le enviaremos tus mensajes, las fotos y archivos que
            adjuntes, tu borrador y{" "}
            {personal
              ? "tu nombre"
              : "los nombres de las personas de este espacio"}
            .
          </p>
          <p>
            Tapa los números de tarjeta o cuenta y los saldos antes de adjuntar.
            Si prefieres no usarlo, elige «Manual».
          </p>
          <button
            type="button"
            className={styles.primary}
            onClick={() => {
              try {
                localStorage.setItem(noticeKey, "si");
              } catch {}
              setDismissed(true);
              window.dispatchEvent(new Event(noticeEvent));
              requestAnimationFrame(() => area.current?.focus());
            }}
          >
            Entiendo, usar el asistente
          </button>
        </div>
      ) : (
        <AttachedFiles
          value={{
            files: library,
            tell: (text) =>
              setMessages((current) => [...current, { role: "user", text }]),
          }}
        >
          <input
            ref={input}
            type="file"
            hidden
            multiple
            aria-label="Adjuntar fotos o archivos"
            accept="image/*,.pdf,.xlsx,.csv,.txt"
            onChange={picked}
          />
          <input
            ref={camera}
            type="file"
            hidden
            aria-label="Tomar una foto"
            accept="image/*"
            capture="environment"
            onChange={picked}
          />
          {stage === "reading" ? (
            <ReadingPanel
              reading={{
                ...reading,
                ask: () => {
                  closing.current = false;
                  reading.ask();
                },
              }}
              onDiscard={reading.discard}
            />
          ) : stage === "files" ? (
            tray()
          ) : null}
          <div
            className={styles.columns}
            data-guiding={guiding}
            hidden={stage !== ""}
          >
            {guiding ? null : (
              <div className={styles.start}>
                <h3>¿Qué gastaste?</h3>
                <p>
                  Escríbelo o adjunta la boleta. Yo completo lo que pueda y te
                  pregunto solo lo que falte.
                </p>
                <div>
                  <button
                    type="button"
                    className={styles.camera}
                    disabled={locked}
                    onClick={() => camera.current?.click()}
                  >
                    <CameraIcon size={20} aria-hidden="true" /> Tomar foto
                  </button>
                  <button
                    type="button"
                    disabled={locked}
                    title="Fotos, PDF, Excel, CSV o texto"
                    onClick={pick}
                  >
                    <PaperclipIcon size={20} aria-hidden="true" /> Adjuntar
                  </button>
                </div>
                {messages.length ? null : (
                  <p>
                    Puedes escribir, por ejemplo:
                    <br />
                    «Taxi 25 soles, ayer»
                    <br />
                    {personal
                      ? "«Compras 80 soles, hoy»"
                      : loose
                        ? "«Cena 180 soles entre Hugo, Inés y yo»"
                        : "«Cena 180 soles, pagué yo, entre todos»"}
                  </p>
                )}
              </div>
            )}
            {messages.length ? (
              <div
                ref={log}
                className={styles.log}
                role="log"
                aria-label="Conversación"
                tabIndex={0}
              >
                {messages.map((message, index) => (
                  <p
                    key={index}
                    className={
                      message.role === "user" ? styles.user : styles.assistant
                    }
                  >
                    <span className={styles.hidden}>
                      {message.role === "user" ? "Tú: " : "Asistente: "}
                    </span>
                    {message.text}
                  </p>
                ))}
              </div>
            ) : null}
            {children}
          </div>
          <p role="status" className={styles.busy}>
            {busy === "thinking"
              ? stage === "reading"
                ? ""
                : files.length
                  ? "Leyendo lo que adjuntaste…"
                  : "Preparando…"
              : busy === "reading"
                ? "Abriendo lo que adjuntaste…"
                : ""}
          </p>
          {files.length === 1 ? (
            <ul className={styles.files} aria-label="Archivos adjuntos">
              {files.map((file, index) => (
                <li key={index}>
                  <span title={file.name}>{file.name}</span>
                  <button
                    type="button"
                    disabled={locked}
                    aria-label={`Quitar ${file.name}`}
                    onClick={() => {
                      setFiles(files.filter((_, at) => at !== index));
                    }}
                  >
                    <XIcon size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <form
            className={styles.form}
            hidden={stage !== ""}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <button
              type="button"
              className={styles.clip}
              disabled={locked}
              aria-label="Adjuntar archivo"
              title="Fotos, PDF, Excel, CSV o texto"
              onClick={pick}
            >
              <PaperclipIcon size={22} aria-hidden="true" />
            </button>
            <textarea
              ref={area}
              aria-label="Mensaje"
              placeholder={(guiding && placeholder) || "Escribe qué gastaste"}
              rows={1}
              maxLength={CHAT_LIMITS.message - 200}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onPaste={paste}
              onKeyDown={(event) => {
                // On phones Enter keeps adding lines.
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  window.matchMedia("(pointer: fine)").matches
                ) {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
            <button
              aria-label="Enviar"
              title="Enviar"
              disabled={locked || waiting || (!text.trim() && !files.length)}
            >
              <ArrowUpIcon size={22} weight="bold" aria-hidden="true" />
            </button>
          </form>
          <p className={styles.hint} hidden={stage !== ""}>
            Puede equivocarse: revisa cada paso antes de agregar.
          </p>
        </AttachedFiles>
      )}
    </section>
  );
}
