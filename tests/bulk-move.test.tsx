import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ChainTableBody } from "../components/chain-table.tsx";
import type { ChainSort } from "../components/chain-table.tsx";
import { folderMoveTargets, planBulkMove } from "../src/core/source-organization.ts";
import type { SourceDirectory, SourceOrganization } from "../src/core/source-organization.ts";

const folder = (id: string, name: string, parentId: string | null) => ({ id, name, parentId, createdAt: "2026-12-04T00:00:00Z" });
const STATE: SourceOrganization = {
	version: 1,
	folders: [folder("comp", "COMP1945", null), folder("econ", "ECON2123", null), folder("ch", "Chapters", "econ"), folder("old", "Old", "comp")],
	placements: { s1: { folderId: "comp" }, s2: { folderId: "comp" }, s3: { folderId: null }, s4: { folderId: "old" }, s5: { folderId: "econ" } },
};

describe("planBulkMove", () => {
	it("moves every selected source into the target, skipping ones already there", () => {
		const actions = planBulkMove(STATE, { sources: ["s1", "s2", "s3", "s5"], folders: [] }, "econ");
		assert.deepEqual(actions, [
			{ action: "move", kind: "source", id: "s1", parentId: "econ" },
			{ action: "move", kind: "source", id: "s2", parentId: "econ" },
			{ action: "move", kind: "source", id: "s3", parentId: "econ" },
		]);
	});

	it("moves to the top level with a null target", () => {
		assert.deepEqual(planBulkMove(STATE, { sources: ["s1", "s3"], folders: [] }, null), [{ action: "move", kind: "source", id: "s1", parentId: null }]);
	});

	it("lets a selected folder carry its contents instead of moving them one by one", () => {
		const actions = planBulkMove(STATE, { sources: ["s4", "s1"], folders: ["old"] }, "econ");
		assert.deepEqual(actions, [
			{ action: "move", kind: "folder", id: "old", parentId: "econ" },
			{ action: "move", kind: "source", id: "s1", parentId: "econ" },
		]);
	});

	it("never moves a folder into itself or its own subfolder", () => {
		assert.deepEqual(planBulkMove(STATE, { sources: [], folders: ["econ"] }, "ch"), []);
		assert.deepEqual(planBulkMove(STATE, { sources: [], folders: ["econ"] }, "econ"), []);
	});
});

describe("folderMoveTargets", () => {
	it("lists folders A-Z with their depth, children under parents", () => {
		assert.deepEqual(folderMoveTargets(STATE).map((t) => `${t.depth}:${t.name}`), ["0:COMP1945", "1:Old", "0:ECON2123", "1:Chapters"]);
	});
});

describe("ChainTableBody Move to… button", () => {
	const directory: SourceDirectory = { organization: STATE, sources: [{ id: "s1", kind: "notes", label: "ch01", createdAt: "2026-12-04T00:00:00Z" }] } as SourceDirectory;
	const base = {
		nodes: [], chains: [], sessions: {}, fileSources: {}, query: "", onQuery: () => {}, sort: { col: "name", dir: 1 } as ChainSort, onSort: () => {},
		selection: new Set<string>(), selectMode: false, expandedClusters: new Set<string>(), expandedChains: new Set<string>(),
		onToggleCluster: () => {}, onToggleChain: () => {}, onToggleNodes: () => {}, onClear: () => {}, onDelete: () => {}, onClose: () => {},
	};
	const render = (props: Record<string, unknown>) => renderMarkup(<InteractionLayersProvider>{React.createElement(ChainTableBody, { ...base, ...props })}</InteractionLayersProvider>);

	it("appears in the selection bar before the delete fence when moving is possible", () => {
		const html = render({ directory, selectedSources: new Set(["s1"]), onMoveTo: () => {} });
		assert.ok(html.includes('data-testid="chain-move"'));
		assert.ok(html.includes("Move to…"));
		assert.ok(html.indexOf('data-testid="chain-move"') < html.indexOf('data-testid="chain-danger-divider"'));
	});

	it("is absent without a move handler and while picking for practice", () => {
		assert.ok(!render({ directory, selectedSources: new Set(["s1"]) }).includes('data-testid="chain-move"'));
		assert.ok(!render({ directory, selectMode: true, selection: new Set(["a"]), onMoveTo: () => {} }).includes('data-testid="chain-move"'));
	});
});
