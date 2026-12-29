
import { Injectable } from "../../../../container";
import type { DateTimeLakes } from "../interfaces/structure";
import { uuidv4, uuidv7 } from "./uuid";


/** Small helpers the CLI services share: names, UUIDs, and the timestamps of migration file names. */
@Injectable()
export class ToolLakesService 
{
    /** `str` with its first letter in upper case: 'user' → 'User'. An empty text is returned as it is. */
    capitalizeFirstLetter(str: string): string {
        if (!str) return str;
        return str.charAt(0).toUpperCase() + str.slice(1);
    }



    /** A random UUID, version 4. */
    uuidv4(): string {
        return uuidv4();
    }

    /** A time-ordered UUID, version 7: sorts by creation time. */
    uuidv7(): string {
        return uuidv7();
    }

    /** The parts of `date` (local time), each but the year padded to two digits: { yeah: 2026, month: '12', day: '05', ... }. */
    getDateTime(date:Date = new Date()): DateTimeLakes {
        // getMonth() is 0-indexed, so add 1
        const dateTime:  DateTimeLakes = {
            yeah:  date.getFullYear(),
            month: String(date.getMonth() + 1).padStart(2, '0'),
            day: String(date.getDate()).padStart(2, '0'),
            hours: String(date.getHours()).padStart(2, '0'),
            minutes: String(date.getMinutes()).padStart(2, '0'),
            seconds: String(date.getSeconds()).padStart(2, '0')
        }

        return dateTime;
    }

    /** The time of a migration, as its file name starts with: 2026_12_27_101500. */
    migrationTimestamp(date: Date = new Date()): string {
        const t = this.getDateTime(date);
        return `${t.yeah}_${t.month}_${t.day}_${t.hours}${t.minutes}${t.seconds}`;
    }
}