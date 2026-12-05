import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AdminRoutingMatrixCard } from "./AdminRoutingMatrixCard";
import type { Bootstrap } from "../../types";
import {
  createRole,
  deleteRoom,
  updateRole,
  updateRoom,
  updateRoutingMatrix,
} from "../../api";

vi.mock("../../api", () => ({
  updateRoutingMatrix: vi.fn().mockResolvedValue(undefined),
  updateRole: vi.fn().mockResolvedValue(undefined),
  updateRoom: vi.fn().mockResolvedValue(undefined),
  createRole: vi.fn().mockResolvedValue(undefined),
  createRoom: vi.fn().mockResolvedValue(undefined),
  deleteRole: vi.fn().mockResolvedValue(undefined),
  deleteRoom: vi.fn().mockResolvedValue(undefined),
}));

const appData: Bootstrap = {
  self: { id: "u1", username: "admin", roleId: "op" },
  users: [{ id: "u1", username: "admin", roleId: "op" }],
  roles: [
    { id: "audio", name: "Audio" },
    { id: "video", name: "Video" },
  ],
  rooms: [
    {
      id: "foh",
      name: "FOH",
      senderRoleIds: ["audio"],
      receiverRoleIds: ["audio", "video"],
      forcedListenRoleIds: [],
    },
    {
      id: "stage",
      name: "Stage",
      senderRoleIds: [],
      receiverRoleIds: ["video"],
      forcedListenRoleIds: [],
    },
  ],
  broadcastGroups: [],
  ackEnabled: true,
  appVersion: { version: "dev", buildTimestamp: "2026-03-10" },
};

describe("AdminRoutingMatrixCard", () => {
  it("is visible by default and can be collapsed", async () => {
    const user = userEvent.setup();
    render(
      <AdminRoutingMatrixCard
        token="tok"
        adminPin="1234"
        appData={appData}
        refreshBootstrapData={vi.fn()}
      />,
    );

    // Initially expanded
    expect(screen.getByRole("table")).toBeVisible();
    expect(screen.getByText("Role ╲ Party line")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows talk and hearing as separate switches", () => {
    render(
      <AdminRoutingMatrixCard
        token="tok"
        adminPin="1234"
        appData={{
          ...appData,
          roles: [
            { id: "audio", name: "Audio", defaultVoiceMode: "always_on" },
            { id: "video", name: "Video" },
          ],
        }}
        refreshBootstrapData={vi.fn()}
      />,
    );
    const talk = (where: string) =>
      screen.getByRole("button", { name: `${where}: may talk` });
    expect(talk("Audio on FOH")).toHaveAttribute("aria-pressed", "true");
    expect(talk("Video on FOH")).toHaveAttribute("aria-pressed", "false");
    expect(
      screen.getByLabelText(
        "Audio on FOH: may listen (switched at the station)",
      ),
    ).toHaveTextContent("Hear");
    expect(screen.getByLabelText("Audio on Stage: cannot hear")).toBeVisible();
    expect(screen.getByText("Open at login")).toBeVisible();
    expect(screen.getByText("Push to talk only")).toBeVisible();
  });

  it("switches talk and hearing independently and saves", async () => {
    const user = userEvent.setup();
    const refreshBootstrapData = vi.fn().mockResolvedValue(undefined);
    render(
      <AdminRoutingMatrixCard
        token="tok"
        adminPin="1234"
        appData={appData}
        refreshBootstrapData={refreshBootstrapData}
      />,
    );
    expect(screen.queryByText("Save changes")).not.toBeInTheDocument();

    // Hearing: may listen → always → cannot hear; talk stays as it was.
    const hearVideo = "Video on FOH: may listen (switched at the station)";
    await user.click(screen.getByLabelText(hearVideo));
    expect(screen.getByLabelText("Video on FOH: always hears")).toHaveClass(
      "changed",
    );
    await user.click(screen.getByLabelText("Video on FOH: always hears"));
    expect(screen.getByLabelText("Video on FOH: cannot hear")).toBeVisible();
    await user.click(screen.getByLabelText("Video on FOH: cannot hear"));
    expect(screen.getByLabelText(hearVideo)).not.toHaveClass("changed");

    // Talk is its own switch: talk without hearing is allowed.
    await user.click(
      screen.getByRole("button", { name: "Audio on Stage: may talk" }),
    );
    await user.click(screen.getByText("Save changes"));
    await waitFor(() => {
      expect(updateRoutingMatrix).toHaveBeenCalledWith(
        "tok",
        "1234",
        expect.arrayContaining([
          expect.objectContaining({
            roomId: "stage",
            senderRoleIds: ["audio"],
            receiverRoleIds: ["video"],
          }),
        ]),
      );
      expect(refreshBootstrapData).toHaveBeenCalled();
    });
  });

  it("edits a role in its fold-out row and saves it", async () => {
    const user = userEvent.setup();
    render(
      <AdminRoutingMatrixCard
        token="tok"
        adminPin="1234"
        appData={appData}
        refreshBootstrapData={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Video" }));
    const panel = screen.getByRole("group", { name: "Role Video" });
    expect(
      within(panel).getByRole("radio", { name: /Push to talk only/ }),
    ).toHaveAttribute("aria-checked", "true");
    await user.click(
      within(panel).getByRole("radio", { name: /Always on allowed/ }),
    );
    await user.selectOptions(
      within(panel).getByLabelText("Starts on party line"),
      "stage",
    );
    expect(
      within(panel).getByRole("radio", { name: /Always on allowed/ }),
    ).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByText("Save changes"));
    await waitFor(() =>
      expect(updateRole).toHaveBeenCalledWith(
        "tok",
        "1234",
        "video",
        expect.objectContaining({
          name: "Video",
          defaultRoomId: "stage",
          alwaysOnAllowed: true,
        }),
      ),
    );
  });

  it("renames a party line with its role lists from the matrix", async () => {
    const user = userEvent.setup();
    render(
      <AdminRoutingMatrixCard
        token="tok"
        adminPin="1234"
        appData={appData}
        refreshBootstrapData={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Stage" }));
    const name = screen.getByLabelText("Party line name");
    await user.clear(name);
    await user.type(name, "Bühne");
    await user.selectOptions(screen.getByLabelText("Priority"), "3");
    await user.click(screen.getByText("Save changes"));
    await waitFor(() =>
      expect(updateRoom).toHaveBeenCalledWith("tok", "1234", "stage", {
        name: "Bühne",
        priorityLevel: 3,
        senderRoleIds: [],
        receiverRoleIds: ["video"],
        forcedListenRoleIds: [],
      }),
    );
  });

  it("adds a role with an id from its name", async () => {
    const user = userEvent.setup();
    render(
      <AdminRoutingMatrixCard
        token="tok"
        adminPin="1234"
        appData={appData}
        refreshBootstrapData={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    await user.type(
      screen.getByLabelText("New role name"),
      "Bühne links{Enter}",
    );
    await waitFor(() =>
      expect(createRole).toHaveBeenCalledWith("tok", "1234", {
        id: "buhne-links",
        name: "Bühne links",
      }),
    );
  });

  it("deletes a party line after asking, but not with unsaved edits", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(
      <AdminRoutingMatrixCard
        token="tok"
        adminPin="1234"
        appData={appData}
        refreshBootstrapData={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Stage" }));
    await user.click(screen.getByLabelText("Audio on Stage: cannot hear"));
    expect(screen.getByText("Delete party line")).toBeDisabled();
    await user.click(screen.getByText("Discard"));
    await user.click(screen.getByText("Delete party line"));
    await waitFor(() =>
      expect(deleteRoom).toHaveBeenCalledWith("tok", "1234", "stage"),
    );
  });

  it("discard resets changes", async () => {
    const user = userEvent.setup();
    render(
      <AdminRoutingMatrixCard
        token="tok"
        adminPin="1234"
        appData={appData}
        refreshBootstrapData={vi.fn()}
      />,
    );

    await user.click(screen.getByLabelText("Audio on Stage: cannot hear"));
    await user.click(screen.getByText("Discard"));
    expect(screen.getByLabelText("Audio on Stage: cannot hear")).toBeVisible();
    expect(screen.queryByText("Save changes")).not.toBeInTheDocument();
  });

  it("offers adding when there are no roles or party lines yet", () => {
    render(
      <AdminRoutingMatrixCard
        token="tok"
        adminPin="1234"
        appData={{ ...appData, roles: [], rooms: [] }}
        refreshBootstrapData={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("New role name")).toBeVisible();
    expect(screen.getByLabelText("New party line name")).toBeVisible();
  });
});
