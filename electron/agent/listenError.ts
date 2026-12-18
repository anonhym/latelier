/** Why the Agent socket server is not listening, as a phrase for "could not start listening: {reason}" (X27 §4.4). */
export const LISTEN_ERROR_ANSWERED = "another copy of L'Atelier or another program is already listening on the Agent socket";

/** A thrown listen error mapped by its `code`; the driver's or the OS's own text is never shown. */
export function listenErrorReason(code: string | undefined): string {
  switch (code) {
    case 'EADDRINUSE':
      return 'the socket path is in use';
    case 'EACCES':
    case 'EPERM':
      return 'permission was denied on the socket folder';
    default:
      return 'an unexpected error (see the log)';
  }
}
