import { Fragment, useMemo, useState } from "react";
import type { Bootstrap, Room, Role } from "../../types";
import {
  createRole,
  createRoom,
  deleteRole,
  deleteRoom,
  updateRole,
  updateRoom,
  updateRoutingMatrix,
} from "../../api";
import { Icon } from "../Icon";
import { useAdminAction } from "./useAdminAction";

type AdminRoutingMatrixCardProps = {
  token: string;
  adminPin: string;
  appData: Bootstrap;
  refreshBootstrapData: () => Promise<void>;
};

type CellState = { talk: boolean; listen: boolean; forced: boolean };
type Matrix = Record<string, Record<string, CellState>>;

type Hearing = "no" | "can" | "always";

function hearingOf(cell: CellState): Hearing {
  return !cell.listen ? "no" : cell.forced ? "always" : "can";
}

/** The hearing switch steps: cannot hear → may listen → always hears. */
const nextHearing: Record<Hearing, Pick<CellState, "listen" | "forced">> = {
  no: { listen: true, forced: false },
  can: { listen: true, forced: true },
  always: { listen: false, forced: false },
};

const hearingWords: Record<Hearing, string> = {
  no: "cannot hear",
  can: "may listen (switched at the station)",
  always: "always hears",
};

const emptyCell: CellState = { talk: false, listen: false, forced: false };

const priorityOptions = [
  { value: 0, label: "Low" },
  { value: 1, label: "Normal" },
  { value: 2, label: "High" },
  { value: 3, label: "Critical" },
];

/** Everything about a role that is edited in its fold-out row. */
type RoleDraft = {
  name: string;
  defaultRoomId: string;
  defaultVoiceMode: "ptt" | "always_on";
  defaultSimpleView: boolean;
  exclusive: boolean;
  alwaysOnAllowed: boolean;
};

type RoomDraft = { name: string; priorityLevel: number };

function roleDraftOf(role: Role): RoleDraft {
  return {
    name: role.name,
    defaultRoomId: role.defaultRoomId ?? "",
    defaultVoiceMode:
      role.defaultVoiceMode === "always_on" ? "always_on" : "ptt",
    defaultSimpleView: !!role.defaultSimpleView,
    exclusive: !!role.exclusive,
    alwaysOnAllowed: !!role.alwaysOnAllowed,
  };
}

function roomDraftOf(room: Room): RoomDraft {
  return { name: room.name, priorityLevel: room.priorityLevel ?? 1 };
}

/** The three microphone choices of a role, from strict to open. */
type MicMode = "ptt" | "allowed" | "open";

function micModeOf(d: RoleDraft): MicMode {
  if (d.defaultVoiceMode === "always_on") return "open";
  return d.alwaysOnAllowed ? "allowed" : "ptt";
}

const micModes: {
  value: MicMode;
  label: string;
  hint: string;
  draft: Pick<RoleDraft, "defaultVoiceMode" | "alwaysOnAllowed">;
}[] = [
  {
    value: "ptt",
    label: "Push to talk only",
    hint: "Talk only while the button is held",
    draft: { defaultVoiceMode: "ptt", alwaysOnAllowed: false },
  },
  {
    value: "allowed",
    label: "Always on allowed",
    hint: "Starts with push to talk, the user may open the mic",
    draft: { defaultVoiceMode: "ptt", alwaysOnAllowed: true },
  },
  {
    value: "open",
    label: "Open at login",
    hint: "The mic is open right after login",
    draft: { defaultVoiceMode: "always_on", alwaysOnAllowed: true },
  },
];

const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

/** IDs are made from the name: "Stage left" → "stage-left". */
function slugOf(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function buildMatrix(roles: Role[], rooms: Room[]): Matrix {
  const matrix: Matrix = {};
  for (const role of roles) {
    matrix[role.id] = {};
    for (const room of rooms) {
      matrix[role.id][room.id] = {
        talk: (room.senderRoleIds ?? []).includes(role.id),
        listen: (room.receiverRoleIds ?? []).includes(role.id),
        forced: (room.forcedListenRoleIds ?? []).includes(role.id),
      };
    }
  }
  return matrix;
}

/** One party line's role lists, as the API takes them. */
function entryFor(matrix: Matrix, roles: Role[], roomId: string) {
  const pick = (key: keyof CellState) =>
    roles.filter((r) => matrix[r.id]?.[roomId]?.[key]).map((r) => r.id);
  return {
    senderRoleIds: pick("talk"),
    receiverRoleIds: pick("listen"),
    forcedListenRoleIds: pick("forced"),
  };
}

function draftsOf(roles: Role[], rooms: Room[]) {
  return {
    matrix: buildMatrix(roles, rooms),
    roles: Object.fromEntries(roles.map((r) => [r.id, roleDraftOf(r)])),
    rooms: Object.fromEntries(rooms.map((r) => [r.id, roomDraftOf(r)])),
  };
}

/**
 * The one place for roles and party lines: who talks and hears where, and
 * (folded out from a role or party line) their own settings. Edits are
 * collected and saved together; adding and deleting happen right away.
 */
export function AdminRoutingMatrixCard({
  token,
  adminPin,
  appData,
  refreshBootstrapData,
}: AdminRoutingMatrixCardProps) {
  const { roles, rooms } = appData;
  const [isOpen, setIsOpen] = useState(true);
  const { busy, error, run } = useAdminAction({
    onSuccess: refreshBootstrapData,
    defaultErrorMessage: "could not save",
  });

  const serverMatrix = useMemo(() => buildMatrix(roles, rooms), [roles, rooms]);
  const [drafts, setDrafts] = useState(() => draftsOf(roles, rooms));
  const [openRoleId, setOpenRoleId] = useState<string | null>(null);
  const [openRoomId, setOpenRoomId] = useState<string | null>(null);
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoomName, setNewRoomName] = useState("");

  // New server data (after a save, add or delete) replaces the drafts.
  const [seen, setSeen] = useState({ roles, rooms });
  if (seen.roles !== roles || seen.rooms !== rooms) {
    setSeen({ roles, rooms });
    setDrafts(draftsOf(roles, rooms));
  }

  const matrixDirty = roles.some((role) =>
    rooms.some(
      (room) =>
        !same(
          drafts.matrix[role.id]?.[room.id] ?? emptyCell,
          serverMatrix[role.id]?.[room.id] ?? emptyCell,
        ),
    ),
  );
  const changedRoles = roles.filter(
    (r) => drafts.roles[r.id] && !same(drafts.roles[r.id], roleDraftOf(r)),
  );
  const changedRooms = rooms.filter(
    (r) => drafts.rooms[r.id] && !same(drafts.rooms[r.id], roomDraftOf(r)),
  );
  const isDirty =
    matrixDirty || changedRoles.length > 0 || changedRooms.length > 0;

  function updateCell(
    roleId: string,
    roomId: string,
    change: (cell: CellState) => Partial<CellState>,
  ) {
    setDrafts((prev) => {
      const cell = prev.matrix[roleId]?.[roomId] ?? emptyCell;
      return {
        ...prev,
        matrix: {
          ...prev.matrix,
          [roleId]: {
            ...prev.matrix[roleId],
            [roomId]: { ...cell, ...change(cell) },
          },
        },
      };
    });
  }

  function updateRoleDraft(roleId: string, change: Partial<RoleDraft>) {
    setDrafts((prev) => ({
      ...prev,
      roles: { ...prev.roles, [roleId]: { ...prev.roles[roleId], ...change } },
    }));
  }

  function updateRoomDraft(roomId: string, change: Partial<RoomDraft>) {
    setDrafts((prev) => ({
      ...prev,
      rooms: { ...prev.rooms, [roomId]: { ...prev.rooms[roomId], ...change } },
    }));
  }

  function saveAll() {
    void run(async () => {
      // updateRoom also writes the room's role lists, so send the drafted ones.
      for (const room of changedRooms) {
        await updateRoom(token, adminPin, room.id, {
          ...drafts.rooms[room.id],
          ...entryFor(drafts.matrix, roles, room.id),
        });
      }
      if (matrixDirty) {
        await updateRoutingMatrix(
          token,
          adminPin,
          rooms.map((room) => ({
            roomId: room.id,
            ...entryFor(drafts.matrix, roles, room.id),
          })),
        );
      }
      for (const role of changedRoles) {
        const d = drafts.roles[role.id];
        await updateRole(token, adminPin, role.id, {
          ...d,
          defaultRoomId: d.defaultRoomId || undefined,
          // Starting always on needs the permission.
          alwaysOnAllowed:
            d.alwaysOnAllowed || d.defaultVoiceMode === "always_on",
        });
      }
    });
  }

  function addRole() {
    const name = newRoleName.trim();
    const id = slugOf(name);
    if (!id) return;
    void run(async () => {
      await createRole(token, adminPin, { id, name });
      setNewRoleName("");
      setOpenRoleId(id);
    });
  }

  function addRoom() {
    const name = newRoomName.trim();
    const id = slugOf(name);
    if (!id) return;
    void run(async () => {
      await createRoom(token, adminPin, { id, name, priorityLevel: 1 });
      setNewRoomName("");
    });
  }

  function removeRole(role: Role) {
    if (!window.confirm(`Delete the role "${role.name}"?`)) return;
    void run(async () => {
      await deleteRole(token, adminPin, role.id);
      setOpenRoleId(null);
    });
  }

  function removeRoom(room: Room) {
    if (!window.confirm(`Delete the party line "${room.name}"?`)) return;
    void run(async () => {
      await deleteRoom(token, adminPin, room.id);
      setOpenRoomId(null);
    });
  }

  // Adding or deleting reloads everything, so unsaved edits would be lost.
  const structureLocked = busy || isDirty;
  const lockedHint = isDirty ? "Save or discard your changes first" : undefined;
  const openRoom = rooms.find((r) => r.id === openRoomId);
  const roomDraft = openRoom ? drafts.rooms[openRoom.id] : undefined;
  const roleName = (role: Role) => drafts.roles[role.id]?.name || role.name;
  const roomName = (room: Room) => drafts.rooms[room.id]?.name || room.name;

  return (
    <div className="admin-card">
      <div className="admin-card-header">
        <div className="admin-card-title">Roles and party lines</div>
        <div className="admin-card-actions">
          <button
            className="admin-toggle-button"
            onClick={() => setIsOpen((v) => !v)}
            aria-expanded={isOpen}
          >
            {isOpen ? "Hide" : "Show"}
          </button>
        </div>
      </div>
      {isOpen ? (
        <div className="admin-card-body">
          {error ? <p className="admin-error">{error}</p> : null}

          <p className="routing-matrix-hint">
            Each field has two switches: the microphone (may talk) and the
            headphones (cannot hear → <strong>Hear</strong>: the station
            switches listening on and off → <strong>Always</strong>: always
            listening). Click a role or a party line to change its settings.
            Changes apply after Save.
          </p>

          {openRoom && roomDraft ? (
            <div
              className="routing-matrix-panel"
              role="group"
              aria-label={`Party line ${openRoom.name}`}
            >
              <label>
                Party line name
                <input
                  value={roomDraft.name}
                  onChange={(e) =>
                    updateRoomDraft(openRoom.id, { name: e.target.value })
                  }
                />
              </label>
              <label>
                Priority
                <select
                  value={roomDraft.priorityLevel}
                  onChange={(e) =>
                    updateRoomDraft(openRoom.id, {
                      priorityLevel: Number(e.target.value),
                    })
                  }
                >
                  {priorityOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="routing-matrix-panel-actions">
                <button
                  className="danger"
                  disabled={structureLocked}
                  title={lockedHint}
                  onClick={() => removeRoom(openRoom)}
                >
                  Delete party line
                </button>
                <button
                  className="secondary"
                  onClick={() => setOpenRoomId(null)}
                >
                  Close
                </button>
              </div>
            </div>
          ) : null}

          <div className="routing-matrix-wrapper">
            <table className="routing-matrix">
              <thead>
                <tr>
                  <th className="routing-matrix-corner">Role ╲ Party line</th>
                  {rooms.map((room) => (
                    <th key={room.id} className="routing-matrix-col-header">
                      <button
                        type="button"
                        className="routing-matrix-name"
                        aria-expanded={openRoomId === room.id}
                        onClick={() =>
                          setOpenRoomId((id) =>
                            id === room.id ? null : room.id,
                          )
                        }
                      >
                        {roomName(room)}
                      </button>
                    </th>
                  ))}
                  <th className="routing-matrix-col-header">
                    <form
                      className="routing-matrix-add"
                      onSubmit={(e) => {
                        e.preventDefault();
                        addRoom();
                      }}
                    >
                      <input
                        value={newRoomName}
                        onChange={(e) => setNewRoomName(e.target.value)}
                        placeholder="New party line"
                        aria-label="New party line name"
                      />
                      <button
                        type="submit"
                        className="secondary"
                        disabled={structureLocked || !slugOf(newRoomName)}
                        title={lockedHint}
                      >
                        Add
                      </button>
                    </form>
                  </th>
                </tr>
              </thead>
              <tbody>
                {roles.map((role) => {
                  const d = drafts.roles[role.id] ?? roleDraftOf(role);
                  const open = openRoleId === role.id;
                  return (
                    <Fragment key={role.id}>
                      <tr>
                        <th className="routing-matrix-row-header">
                          <button
                            type="button"
                            className="routing-matrix-name"
                            aria-expanded={open}
                            onClick={() => setOpenRoleId(open ? null : role.id)}
                          >
                            {roleName(role)}
                          </button>
                          <span className="routing-matrix-role-mode">
                            {
                              micModes.find((m) => m.value === micModeOf(d))
                                ?.label
                            }
                          </span>
                        </th>
                        {rooms.map((room) => {
                          const cell =
                            drafts.matrix[role.id]?.[room.id] ?? emptyCell;
                          const saved =
                            serverMatrix[role.id]?.[room.id] ?? emptyCell;
                          const hear = hearingOf(cell);
                          const where = `${roleName(role)} on ${roomName(room)}`;
                          return (
                            <td key={room.id} className="routing-matrix-cell">
                              <button
                                type="button"
                                className={`routing-matrix-part talk${cell.talk ? " on" : ""}${cell.talk !== saved.talk ? " changed" : ""}`}
                                onClick={() =>
                                  updateCell(role.id, room.id, (c) => ({
                                    talk: !c.talk,
                                  }))
                                }
                                disabled={busy}
                                aria-pressed={cell.talk}
                                aria-label={`${where}: may talk`}
                                title={`${where}: ${cell.talk ? "may talk" : "cannot talk"} (click to change)`}
                              >
                                <Icon name="mic" size={14} />
                                {cell.talk ? "Talk" : null}
                              </button>
                              <button
                                type="button"
                                className={`routing-matrix-part hear ${hear}${hear !== hearingOf(saved) ? " changed" : ""}`}
                                onClick={() =>
                                  updateCell(
                                    role.id,
                                    room.id,
                                    (c) => nextHearing[hearingOf(c)],
                                  )
                                }
                                disabled={busy}
                                aria-label={`${where}: ${hearingWords[hear]}`}
                                title={`${where}: ${hearingWords[hear]} (click to change)`}
                              >
                                <Icon
                                  name={
                                    hear === "always" ? "lock" : "headphones"
                                  }
                                  size={14}
                                />
                                {hear === "always"
                                  ? "Always"
                                  : hear === "can"
                                    ? "Hear"
                                    : null}
                              </button>
                            </td>
                          );
                        })}
                        <td />
                      </tr>
                      {open ? (
                        <tr className="routing-matrix-role-row">
                          <td colSpan={rooms.length + 2}>
                            <div
                              className="routing-matrix-panel"
                              role="group"
                              aria-label={`Role ${role.name}`}
                            >
                              <label>
                                Role name
                                <input
                                  value={d.name}
                                  onChange={(e) =>
                                    updateRoleDraft(role.id, {
                                      name: e.target.value,
                                    })
                                  }
                                />
                              </label>
                              <label>
                                Starts on party line
                                <select
                                  value={d.defaultRoomId}
                                  onChange={(e) =>
                                    updateRoleDraft(role.id, {
                                      defaultRoomId: e.target.value,
                                    })
                                  }
                                >
                                  <option value="">None</option>
                                  {rooms.map((room) => (
                                    <option key={room.id} value={room.id}>
                                      {roomName(room)}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <div
                                className="routing-matrix-mic"
                                role="radiogroup"
                                aria-label="Microphone"
                              >
                                <span>Microphone</span>
                                {micModes.map((m) => (
                                  <button
                                    key={m.value}
                                    type="button"
                                    role="radio"
                                    className="secondary"
                                    aria-checked={micModeOf(d) === m.value}
                                    onClick={() =>
                                      updateRoleDraft(role.id, m.draft)
                                    }
                                  >
                                    <strong>{m.label}</strong>
                                    <small>{m.hint}</small>
                                  </button>
                                ))}
                              </div>
                              <label className="admin-checkbox">
                                <input
                                  type="checkbox"
                                  checked={d.exclusive}
                                  onChange={(e) =>
                                    updateRoleDraft(role.id, {
                                      exclusive: e.target.checked,
                                    })
                                  }
                                />
                                <span>One person at a time</span>
                              </label>
                              <label className="admin-checkbox">
                                <input
                                  type="checkbox"
                                  checked={d.defaultSimpleView}
                                  onChange={(e) =>
                                    updateRoleDraft(role.id, {
                                      defaultSimpleView: e.target.checked,
                                    })
                                  }
                                />
                                <span>Simple phone view</span>
                              </label>
                              <div className="routing-matrix-panel-actions">
                                <button
                                  className="danger"
                                  disabled={structureLocked}
                                  title={lockedHint}
                                  onClick={() => removeRole(role)}
                                >
                                  Delete role
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
                <tr>
                  <th className="routing-matrix-row-header">
                    <form
                      className="routing-matrix-add"
                      onSubmit={(e) => {
                        e.preventDefault();
                        addRole();
                      }}
                    >
                      <input
                        value={newRoleName}
                        onChange={(e) => setNewRoleName(e.target.value)}
                        placeholder="New role"
                        aria-label="New role name"
                      />
                      <button
                        type="submit"
                        className="secondary"
                        disabled={structureLocked || !slugOf(newRoleName)}
                        title={lockedHint}
                      >
                        Add
                      </button>
                    </form>
                  </th>
                  <td colSpan={rooms.length + 1} />
                </tr>
              </tbody>
            </table>
          </div>

          {isDirty ? (
            <div className="admin-form-actions" style={{ marginTop: "0.8rem" }}>
              <button onClick={saveAll} disabled={busy} className="primary">
                {busy ? "Saving…" : "Save changes"}
              </button>
              <button
                onClick={() => setDrafts(draftsOf(roles, rooms))}
                disabled={busy}
                className="secondary"
              >
                Discard
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
