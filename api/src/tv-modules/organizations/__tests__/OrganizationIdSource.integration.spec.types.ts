export type OrgIdSpecAuth = { headers: { Authorization: string } };

export type OrgIdSpecUser = {
    email: string;
    auth: OrgIdSpecAuth;
};

export type OrgIdSpecGetArgs = {
    url: string;
    auth: OrgIdSpecAuth;
    queryOrganizationId: number;
    bodyOrganizationId?: number;
};
