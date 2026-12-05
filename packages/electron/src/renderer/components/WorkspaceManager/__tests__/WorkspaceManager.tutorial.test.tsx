// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

const startTutorial = vi.fn();
const getTutorialStatus = vi.fn();
const getRecentWorkspaces = vi.fn();
const getWorkspaceStats = vi.fn();
const listPlatformProjects = vi.fn();
const openPlatformProject = vi.fn();

(window as unknown as { electronAPI: unknown }).electronAPI = {
  getResolvedThemeSync: () => "dark",
  onThemeChange: vi.fn(),
  workspaceManager: {
    getRecentWorkspaces,
    getWorkspaceStats,
  },
  tutorial: {
    getStatus: getTutorialStatus,
    start: startTutorial,
  },
  platformProjects: {
    list: listPlatformProjects,
    open: openPlatformProject,
  },
};

const { WorkspaceManager } = await import("../WorkspaceManager");

beforeEach(() => {
  listPlatformProjects.mockResolvedValue({ success: true, available: false, projects: [] });
  getRecentWorkspaces.mockResolvedValue([]);
  getTutorialStatus.mockResolvedValue({ success: true, exists: false });
  getWorkspaceStats.mockResolvedValue({
    fileCount: 1,
    markdownCount: 1,
    totalSize: 10,
    recentFiles: [],
  });
  startTutorial.mockResolvedValue({
    success: true,
    reused: false,
    workspacePath: "/Documents/Alran Tutorial",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WorkspaceManager tutorial actions", () => {
  it("starts the tutorial from the welcome card CTA", async () => {
    render(<WorkspaceManager />);

    fireEvent.click(
      await screen.findByTestId("workspace-manager-welcome-tutorial-cta")
    );

    await waitFor(() => expect(startTutorial).toHaveBeenCalledOnce());
  });

  it("shows Open tutorial in both locations when a materialized tutorial exists", async () => {
    getTutorialStatus.mockResolvedValue({
      success: true,
      exists: true,
      workspacePath: "/Documents/Alran Tutorial",
    });
    startTutorial.mockResolvedValue({
      success: true,
      reused: true,
      workspacePath: "/Documents/Alran Tutorial",
    });

    render(<WorkspaceManager />);

    // Both buttons render immediately in their "no tutorial yet" state and only
    // relabel once `tutorial.getStatus()` resolves. Waiting for the *element*
    // would resolve against that first paint — which it did, intermittently,
    // whenever React's scheduler macrotask lost the race to testing-library's
    // under a loaded full-suite run. Wait for the label instead.
    await waitFor(() =>
      expect(
        screen.getByTestId("workspace-manager-sidebar-tutorial-button")
          .textContent
      ).toContain("Open tutorial")
    );
    expect(
      screen.getByTestId("workspace-manager-welcome-tutorial-cta")
        .textContent
    ).toContain("Open tutorial");
    expect(
      within(
        screen.getByTestId("workspace-manager-welcome-tutorial-cta")
      ).queryByText("New")
    ).toBeNull();

    expect(startTutorial).not.toHaveBeenCalled();
  });

  it("renders the welcome card only while no workspace is selected", async () => {
    getRecentWorkspaces.mockResolvedValue([
      {
        path: "/projects/alpha",
        name: "alpha",
        lastOpened: 1700000000000,
        exists: true,
        markdownCount: 2,
      },
    ]);

    render(<WorkspaceManager />);

    expect(
      await screen.findByTestId("workspace-manager-welcome-card")
    ).not.toBeNull();

    fireEvent.click(await screen.findByText("alpha"));

    await waitFor(() =>
      expect(
        screen.queryByTestId("workspace-manager-welcome-card")
      ).toBeNull()
    );
  });

  it("surfaces a tutorial start failure in the manager error toast", async () => {
    getTutorialStatus.mockResolvedValue({ success: true, exists: false });
    startTutorial.mockResolvedValue({
      success: false,
      error: "Tutorial template directory does not exist",
    });

    render(<WorkspaceManager />);
    fireEvent.click(
      await screen.findByTestId("workspace-manager-sidebar-tutorial-button")
    );

    expect(
      await screen.findByText("Tutorial template directory does not exist")
    ).not.toBeNull();
  });
});

describe("WorkspaceManager Ottili Platform projects", () => {
  it("lists the company's projects and opens one as a synced working copy", async () => {
    listPlatformProjects.mockResolvedValue({
      success: true,
      available: true,
      projects: [{ projectId: "proj_01ABCDEFGHJKMNPQRSTV", name: "Website", description: "", updatedAt: "" }],
    });
    openPlatformProject.mockResolvedValue({ success: true, workspacePath: "/home/alran/projects/proj_01ABCDEFGHJKMNPQRSTV" });

    render(<WorkspaceManager />);
    const row = await screen.findByTestId("workspace-manager-platform-project");
    expect(row.textContent).toContain("Website");
    fireEvent.click(row);
    await waitFor(() => expect(openPlatformProject).toHaveBeenCalledWith("proj_01ABCDEFGHJKMNPQRSTV"));
  });

  it("says why a project did not open instead of doing nothing", async () => {
    listPlatformProjects.mockResolvedValue({
      success: true,
      available: true,
      projects: [{ projectId: "proj_01ABCDEFGHJKMNPQRSTV", name: "Website", description: "", updatedAt: "" }],
    });
    openPlatformProject.mockResolvedValue({ success: false, error: "folder_not_found" });

    render(<WorkspaceManager />);
    fireEvent.click(await screen.findByTestId("workspace-manager-platform-project"));
    await screen.findByText("Could not open Website: folder_not_found");
  });

  it("shows no Platform section when the instance has no Platform connection", async () => {
    render(<WorkspaceManager />);
    await waitFor(() => expect(listPlatformProjects).toHaveBeenCalled());
    expect(screen.queryByTestId("workspace-manager-platform-projects")).toBeNull();
  });
});
