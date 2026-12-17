export class AppError extends Error {
  constructor(message, status = 400, code = "bad_request") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Sign in to continue.") {
    super(message, 401, "unauthorized");
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "You do not have permission to do that.") {
    super(message, 403, "forbidden");
  }
}

export class PaymentRequiredError extends AppError {
  constructor(message = "An active Relay subscription is required.") {
    super(message, 402, "payment_required");
  }
}

export class NotFoundError extends AppError {
  constructor(message = "Not found.") {
    super(message, 404, "not_found");
  }
}

export function errorHandler(err, _req, res, _next) {
  const tooLong = err.code === "22001" || /value too long for type character varying/i.test(err.message || "");
  if (tooLong) {
    res.status(400).json({
      status: "error",
      error: "A field on this invoice was too long to save. Upload the file again.",
      code: "bad_request",
    });
    return;
  }
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({
    status: "error",
    error: err.message || "Request failed",
    code: err.code || "server_error",
  });
}
