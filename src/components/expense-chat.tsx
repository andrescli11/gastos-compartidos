"use client";
import {
  ArrowUpIcon,
  CameraIcon,
  PaperclipIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  CHAT_LIMITS,
  type ChatFile,
  type ChatMessage,
  type ChatReply,
  type ChatRequest,
} from "@/domain/expense-chat";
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
  if (kind !== "image" && file.size > CHAT_LIMITS.bytes)
    throw new Error(`${name} supera el límite de 3 MB.`);
  return {
    name,
    kind,
    data: kind === "image" ? await photo(file) : await base64(file),
  };
}
const size = (files: ChatFile[]) =>
  files.reduce((sum, file) => sum + Math.ceil((file.data.length * 3) / 4), 0);

export type ChatHandle = { attach: (files: File[]) => void };

export default function ExpenseChat({
  ref,
  disabled,
  waiting = false,
  personal,
  loose,
  placeholder,
  onSend,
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
  /** Reads the Excel template without AI; null when the file is something else. */
  onTemplate: (file: File) => Promise<string | null>;
  /** The guided steps, once there is something to complete. */
  children?: ReactNode;
}) {
  const accepted = useSyncExternalStore(subscribe, noticeAccepted, () => false);
  const [dismissed, setDismissed] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [files, setFiles] = useState<ChatFile[]>([]);
  /** Files already sent stay in the conversation so they can be asked about. */
  const [sent, setSent] = useState(0);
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

  async function attach(list: File[]) {
    if (!list.length || locked) return;
    setBusy("reading");
    setError("");
    try {
      const next = [...files];
      for (const file of list) {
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
        if (next.length >= CHAT_LIMITS.files)
          throw new Error(
            `Puedes adjuntar hasta ${CHAT_LIMITS.files} archivos por conversación.`,
          );
        const value = await readFile(file);
        if (size([...next, value]) > CHAT_LIMITS.bytes)
          throw new Error("Los archivos superan 3 MB en total.");
        next.push(value);
        setFiles([...next]);
      }
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy("");
    }
  }
  useImperativeHandle(ref, () => ({ attach: (list) => void attach(list) }));
  function picked(event: ChangeEvent<HTMLInputElement>) {
    const list = [...(event.target.files ?? [])];
    event.target.value = "";
    void attach(list);
  }
  async function submit() {
    const attached = files.slice(sent);
    if (locked || waiting || (!text.trim() && !attached.length)) return;
    const typed = text.trim() || "Prepara los gastos de lo que adjunté.";
    const names = attached.map((file) => file.name).join(", ");
    const message: ChatMessage = {
      role: "user",
      text: (names ? `${typed}\n(Adjunto: ${names})` : typed).slice(
        0,
        CHAT_LIMITS.message,
      ),
    };
    const history = [...messages, message];
    setMessages(history);
    setText("");
    setError("");
    setBusy("thinking");
    try {
      const { reply } = await onSend({
        messages: history.slice(-CHAT_LIMITS.messages),
        files,
      });
      setMessages([...history, { role: "assistant", text: reply }]);
      setSent(files.length);
    } catch (cause) {
      // Nothing was applied: give the text back so it can be sent again.
      setMessages(messages);
      setText(text);
      setError((cause as Error).message);
    } finally {
      setBusy("");
      // On a phone this would open the keyboard over the next question.
      if (window.matchMedia("(pointer: fine)").matches)
        requestAnimationFrame(() => area.current?.focus());
    }
  }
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
        <>
          <div className={styles.columns} data-guiding={guiding}>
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
                    onClick={() => input.current?.click()}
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
              ? files.length > sent
                ? "Leyendo lo que adjuntaste…"
                : "Preparando…"
              : busy === "reading"
                ? "Abriendo el archivo…"
                : ""}
          </p>
          {files.length ? (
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
                      if (index < sent) setSent(sent - 1);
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
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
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
            <button
              type="button"
              className={styles.clip}
              disabled={locked}
              aria-label="Adjuntar archivo"
              title="Fotos, PDF, Excel, CSV o texto"
              onClick={() => input.current?.click()}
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
              onPaste={(event) => {
                const list = [...event.clipboardData.files];
                if (!list.length) return;
                event.preventDefault();
                void attach(list);
              }}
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
              disabled={
                locked || waiting || (!text.trim() && files.length === sent)
              }
            >
              <ArrowUpIcon size={22} weight="bold" aria-hidden="true" />
            </button>
          </form>
          <p className={styles.hint}>
            Puede equivocarse: revisa cada paso antes de agregar.
          </p>
        </>
      )}
    </section>
  );
}
