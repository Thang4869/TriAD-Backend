export class OAuthIdentityUntrustedError extends Error {
  constructor() {
    super("OAuth identity email verification is required");
    this.name = "OAuthIdentityUntrustedError";
  }
}

export class OAuthIdentityConflictError extends Error {
  constructor() {
    super(
      "An account with this email already exists; sign in using its existing method",
    );
    this.name = "OAuthIdentityConflictError";
  }
}

export class OAuthAccountDeletedError extends Error {
  constructor() {
    super(
      "This account was deleted and must be restored through Support Center",
    );
    this.name = "OAuthAccountDeletedError";
  }
}
