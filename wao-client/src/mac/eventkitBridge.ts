import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type MacCalendarAuthStatus =
  | "not_determined"
  | "authorized"
  | "denied"
  | "restricted"
  | "unsupported";

export interface MacCalendarAuthState {
  supported: boolean;
  status: MacCalendarAuthStatus;
}

export interface MacSystemCalendar {
  id: string;
  title: string;
  sourceTitle: string;
  colorHex: string;
  type: string;
}

export interface MacSystemCalendarEvent {
  uid: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  url: string | null;
  busy: "BUSY" | "FREE" | "UNKNOWN";
}

export async function getMacCalendarAuthStatus(): Promise<MacCalendarAuthState> {
  return invoke<MacCalendarAuthState>("mac_calendar_auth_status");
}

export async function requestMacCalendarAccess(): Promise<MacCalendarAuthState> {
  return invoke<MacCalendarAuthState>("mac_calendar_request_access");
}

export async function listMacSystemCalendars(): Promise<MacSystemCalendar[]> {
  return invoke<MacSystemCalendar[]>("mac_calendar_list_calendars");
}

export async function listMacCalendarEvents(
  calendarIds: string[],
  fromIso: string,
  toIso: string,
): Promise<MacSystemCalendarEvent[]> {
  if (!calendarIds.length) return [];
  return invoke<MacSystemCalendarEvent[]>("mac_calendar_list_events", {
    calendarIds,
    fromIso,
    toIso,
  });
}

export async function openMacCalendarSettings(): Promise<void> {
  await invoke("mac_calendar_open_settings");
}

export async function onMacCalendarChanged(handler: () => void): Promise<() => void> {
  return listen("mac-calendar-changed", () => handler());
}

export const desktopMacCalendar = {
  authStatus: getMacCalendarAuthStatus,
  requestAccess: requestMacCalendarAccess,
  listCalendars: listMacSystemCalendars,
  listEvents: listMacCalendarEvents,
  openSettings: openMacCalendarSettings,
  onChanged: onMacCalendarChanged,
};
