/**
 * E2E auth fixtures. TEST_USER matches the DB seed from community migrations
 * (user / user1!#Q from app_permissions.sql); the INBOX_* accounts come from
 * fixtures/seed-users.sql, applied by docker-setup.sh.
 */
export const TEST_USER = {
  login: 'user',
  password: 'user1!#Q',
}

export const INBOX_OWNER = {
  login: 'inbox_owner',
  password: 'user1!#Q',
}

export const INBOX_COLLEAGUE = {
  login: 'inbox_colleague',
  password: 'user1!#Q',
}

// Gets a second organization of its own in main-calendar-organizations.spec.ts
export const CALENDAR_ORGS_USER = {
  login: 'calendar_orgs',
  password: 'user1!#Q',
}

// Has its personal workspace only, in main-calendar-single-org.spec.ts
export const CALENDAR_SINGLE_USER = {
  login: 'calendar_single',
  password: 'user1!#Q',
}

// Gets organizations of its own and a project of CALENDAR_PEER_USER in main-calendar-multi-org.spec.ts
export const CALENDAR_MULTI_USER = {
  login: 'calendar_multi',
  password: 'user1!#Q',
}

// Shares a project with CALENDAR_MULTI_USER under a role without date and status rights
export const CALENDAR_PEER_USER = {
  login: 'calendar_peer',
  password: 'user1!#Q',
}
