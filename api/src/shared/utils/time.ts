import {DateTime} from 'luxon';

// Excerpt: the schedule of the OpenSearch crons (`OS_FILES_SYNC`, `OS__BRIDGES_SYNC`): every three hours, on the hour.
export const OPENSEARCH_CRON = '0 0 0,3,6,9,12,15,18,21 * * *';

/**
 * Formats a given date or DateTime object to an ISO 8601 string in UTC.
 *
 * @param {Date | DateTime} date - The date or DateTime object to be formatted.
 * @returns {string} - The ISO 8601 formatted string representing the date in UTC.
 * @throws {Error} - Throws an error if the input is not a valid Date or DateTime object.
 */
export function formatToIso(date: Date | DateTime | string): string {
    if (typeof date === 'string') {
        date = DateTime.fromISO(date);
        if (!date.isValid) throw new Error('Invalid date string, not an ISO8601');
    }

    if (date instanceof Date) {
        date = DateTime.fromJSDate(date);
    }

    return date
        .toUTC(0, {
            keepLocalTime: false
        })
        .toISO({
            format: 'extended',
            suppressMilliseconds: true,
            extendedZone: false,
            includeOffset: true,
            includePrefix: true,
            suppressSeconds: false,
        })!;
}

// … (the other date and recurrence helpers of the CRM omitted)
