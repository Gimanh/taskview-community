export type HandoffSpecBinding = {
    verifier: string;
    challenge: string;
};

export type HandoffSpecTokens = {
    code: string;
    email: string;
};

export type HandoffSpecRedirect = {
    location: string;
    tokens: HandoffSpecTokens | null;
    error: string | null;
};

export type HandoffSpecSocialArgs = {
    email: string;
    // the OAuth state as the provider sends it back; Apple posts it in the body
    state?: string;
    stateInBody?: boolean;
};

export type HandoffSpecSsoArgs = {
    email: string;
    // SAML: RelayState in the body; OIDC: { csrf, relay } in the state query parameter
    relay?: string;
    viaOidcState?: boolean;
};
