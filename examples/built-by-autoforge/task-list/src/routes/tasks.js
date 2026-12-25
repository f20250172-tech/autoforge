import { getAllTasks, createTask, updateTask, deleteTask } from "../db.js";
import { parseJsonBody } from "../body.js";

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

export function handleGetTasks(db, res) {
  try {
    const tasks = getAllTasks(db);
    sendJson(res, 200, tasks);
  } catch (err) {
    sendJson(res, 500, { error: err.message || "Failed to fetch tasks" });
  }
}

export async function handleCreateTask(db, req, res) {
  try {
    const body = await parseJsonBody(req);
    if (!body || typeof body.title !== "string" || !body.title.trim()) {
      sendJson(res, 400, { error: "Task title is required" });
      return;
    }
    const task = createTask(db, body.title.trim());
    sendJson(res, 201, task);
  } catch (err) {
    sendJson(res, 400, { error: err.message || "Invalid JSON body" });
  }
}

export async function handleUpdateTask(db, req, res, id) {
  const numId = Number(id);
  if (isNaN(numId)) {
    sendJson(res, 400, { error: "Invalid task ID" });
    return;
  }

  try {
    const body = await parseJsonBody(req);
    if (body.completed === undefined) {
      sendJson(res, 400, { error: "Field 'completed' is required" });
      return;
    }

    const updated = updateTask(db, numId, body.completed);
    if (!updated) {
      sendJson(res, 404, { error: "Task not found" });
      return;
    }
    sendJson(res, 200, updated);
  } catch (err) {
    sendJson(res, 400, { error: err.message || "Invalid JSON body" });
  }
}

export function handleDeleteTask(db, res, id) {
  const numId = Number(id);
  if (isNaN(numId)) {
    sendJson(res, 400, { error: "Invalid task ID" });
    return;
  }

  try {
    const deleted = deleteTask(db, numId);
    if (!deleted) {
      sendJson(res, 404, { error: "Task not found" });
      return;
    }
    sendJson(res, 200, { ok: true });
  } catch (err) {
    sendJson(res, 500, { error: err.message || "Failed to delete task" });
  }
}
