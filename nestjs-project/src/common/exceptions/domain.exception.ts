export abstract class DomainException extends Error {
  constructor(
    public readonly errorCode: string,
    public readonly httpStatus: number,
    message: string,
    /** Extra response headers the filter must set (e.g. Content-Range on 416). */
    public readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = this.constructor.name;
  }
}

export class EmailAlreadyExistsException extends DomainException {
  constructor() {
    super('EMAIL_ALREADY_EXISTS', 409, 'Email is already registered');
  }
}

export class InvalidCredentialsException extends DomainException {
  constructor() {
    super('INVALID_CREDENTIALS', 401, 'Invalid email or password');
  }
}

export class EmailNotConfirmedException extends DomainException {
  constructor() {
    super('EMAIL_NOT_CONFIRMED', 403, 'Email address has not been confirmed');
  }
}

export class InvalidTokenException extends DomainException {
  constructor() {
    super('INVALID_TOKEN', 401, 'Token is invalid');
  }
}

export class TokenExpiredException extends DomainException {
  constructor() {
    super('TOKEN_EXPIRED', 401, 'Token has expired');
  }
}

export class TokenReuseDetectedException extends DomainException {
  constructor() {
    super(
      'TOKEN_REUSE_DETECTED',
      401,
      'Token reuse detected — all sessions revoked',
    );
  }
}

export class ChannelNotFoundException extends DomainException {
  constructor() {
    super('CHANNEL_NOT_FOUND', 404, 'Channel not found for the current user');
  }
}

export class VideoFileTooLargeException extends DomainException {
  constructor(maxBytes: number) {
    super(
      'VIDEO_FILE_TOO_LARGE',
      400,
      `Video file exceeds the maximum upload size of ${maxBytes} bytes`,
    );
  }
}

export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

export class VideoUploadAlreadyCompletedException extends DomainException {
  constructor() {
    super(
      'VIDEO_UPLOAD_ALREADY_COMPLETED',
      409,
      'Video upload has already been completed',
    );
  }
}

export class VideoUploadIncompleteException extends DomainException {
  constructor(detail: string) {
    super(
      'VIDEO_UPLOAD_INCOMPLETE',
      400,
      `Uploaded parts do not match the upload session: ${detail}`,
    );
  }
}

export class RangeNotSatisfiableException extends DomainException {
  constructor(size: number) {
    super('RANGE_NOT_SATISFIABLE', 416, 'Requested range not satisfiable', {
      'Content-Range': `bytes */${size}`,
    });
  }
}
