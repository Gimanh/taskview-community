export type WorkTimeSource = 'clock' | 'manual'

export type WorkTimeState = 'off' | 'working' | 'on_break'

export type WorkTimeSettings = {
    organizationId: number
    enabled: boolean
}

export type WorkTimeBreak = {
    id: number
    startedAt: string
    endedAt: string | null
}

export type WorkTimeSession = {
    id: number
    organizationId: number
    userId: number
    startedAt: string
    endedAt: string | null
    source: WorkTimeSource
    note: string | null
    autoStopped: boolean
    editedAt: string | null
    breaks: WorkTimeBreak[]
    breakSeconds: number
    workedSeconds: number
}

export type WorkTimeStatus = {
    enabled: boolean
    state: WorkTimeState
    session: WorkTimeSession | null
}

export type WorkTimeMonthDay = {
    day: string
    sessionsCount: number
    breakSeconds: number
    workedSeconds: number
}

export type WorkTimeMonth = {
    month: string
    timezone: string
    workedSeconds: number
    days: WorkTimeMonthDay[]
}

export type WorkTimeBreakInput = {
    startedAt: string
    endedAt: string
}

export type WorkTimeArgUpdateSettings = {
    organizationId: number
    enabled: boolean
}

export type WorkTimeArgOrganization = {
    organizationId: number
}

export type WorkTimeArgFetchSessions = {
    organizationId: number
    from: string
    to: string
}

export type WorkTimeArgCreateSession = {
    organizationId: number
    startedAt: string
    endedAt: string
    note?: string | null
    breaks?: WorkTimeBreakInput[]
}

export type WorkTimeArgUpdateSession = {
    organizationId: number
    sessionId: number
    startedAt?: string
    endedAt?: string
    note?: string | null
    breaks?: WorkTimeBreakInput[]
}

export type WorkTimeArgDeleteSession = {
    organizationId: number
    sessionId: number
}

export type WorkTimeArgMonth = {
    organizationId: number
    month: string
    timezone: string
}
