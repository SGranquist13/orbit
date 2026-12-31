// A working toolbox run refuses messages into its chat (`toolbox::admit`). A send the user made asks
// whether to take the run over, then goes again; declining leaves the text with whoever sent it.

/** `toolbox::BUSY` in the backend. */
export const TOOLBOX_BUSY = "An Agent Toolbox run is working in this chat.";
export const NOT_SENT = "Not sent: the Agent Toolbox run is still working.";
export const TAKEOVER_QUESTION = "An Agent Toolbox run is working in this chat. Sending this takes the run over and stops it.";

export async function asUser<T>(send: () => Promise<T>, ask: (message: string) => Promise<boolean>, takeOver: () => Promise<unknown>): Promise<T> {
  try {
    return await send();
  } catch (e) {
    if (!String(e).includes(TOOLBOX_BUSY)) throw e;
    if (!(await ask(TAKEOVER_QUESTION))) throw NOT_SENT;
    await takeOver();
    return send();
  }
}
