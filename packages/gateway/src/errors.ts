/** An error with an HTTP status, sent to the client in OpenAI's error shape. */
export class HttpError extends Error {
  readonly status: number;
  readonly type: string;

  constructor(status: number, message: string, type = "gateway_error") {
    super(message);
    this.status = status;
    this.type = type;
  }
}

export function openAiError(message: string, type = "gateway_error", code: string | null = null) {
  return { error: { message, type, param: null, code } };
}
