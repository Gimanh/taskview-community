import TvApiBase from './base';
import type { AppResponse } from '@/api/base.types';
import type {
    CalendarFeedArgCreate,
    CalendarFeedArgUpdate,
    CalendarFeedState,
} from './calendar-feed.types';

export default class TvCalendarFeedApi extends TvApiBase {
    protected moduleUrl = '/module/calendar-feed';

    public async fetch() {
        return this.request(
            this.$axios.get<AppResponse<CalendarFeedState>>(`${this.moduleUrl}`)
        );
    }

    public async create(data: CalendarFeedArgCreate) {
        return this.request(
            this.$axios.post<AppResponse<CalendarFeedState>>(`${this.moduleUrl}`, data)
        );
    }

    public async update(data: CalendarFeedArgUpdate) {
        return this.request(
            this.$axios.patch<AppResponse<CalendarFeedState>>(`${this.moduleUrl}`, data)
        );
    }

    public async regenerate() {
        return this.request(
            this.$axios.post<AppResponse<CalendarFeedState>>(`${this.moduleUrl}/regenerate`)
        );
    }

    public async turnOff() {
        return this.request(
            this.$axios.delete<AppResponse<CalendarFeedState>>(`${this.moduleUrl}`)
        );
    }
}
