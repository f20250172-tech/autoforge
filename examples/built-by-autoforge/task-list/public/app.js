// dependsOn: src/routes/tasks.js

document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("task-form") || document.querySelector("form");
  const input = document.getElementById("task-input") || document.querySelector("input[type='text']");
  const list = document.getElementById("task-list") || document.querySelector("ul, ol");

  async function fetchTasks() {
    try {
      const res = await fetch("/api/tasks");
      if (!res.ok) return;
      const tasks = await res.json();
      renderTasks(tasks);
    } catch (err) {
      console.error("Failed to load tasks:", err);
    }
  }

  function renderTasks(tasks) {
    if (!list) return;
    list.innerHTML = "";
    tasks.forEach((task) => {
      list.appendChild(createTaskElement(task));
    });
  }

  function createTaskElement(task) {
    const li = document.createElement("li");
    li.className = "task-item";
    if (task.completed) {
      li.classList.add("completed");
    }
    li.dataset.id = task.id;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(task.completed);
    checkbox.className = "task-checkbox";

    checkbox.addEventListener("change", async () => {
      const isCompleted = checkbox.checked ? 1 : 0;
      try {
        const res = await fetch(`/api/tasks/${task.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ completed: isCompleted }),
        });

        if (!res.ok) {
          checkbox.checked = !checkbox.checked;
          return;
        }

        const updated = await res.json();
        if (updated.completed) {
          li.classList.add("completed");
        } else {
          li.classList.remove("completed");
        }
      } catch (err) {
        checkbox.checked = !checkbox.checked;
        console.error("Failed to update task:", err);
      }
    });

    const titleSpan = document.createElement("span");
    titleSpan.className = "task-title";
    titleSpan.textContent = task.title;

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "delete-btn";
    deleteBtn.textContent = "Delete";

    deleteBtn.addEventListener("click", async () => {
      try {
        const res = await fetch(`/api/tasks/${task.id}`, {
          method: "DELETE",
        });

        if (res.ok) {
          li.remove();
        }
      } catch (err) {
        console.error("Failed to delete task:", err);
      }
    });

    li.appendChild(checkbox);
    li.appendChild(titleSpan);
    li.appendChild(deleteBtn);

    return li;
  }

  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!input) return;

      const title = input.value.trim();
      if (!title) return;

      try {
        const res = await fetch("/api/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title }),
        });

        if (!res.ok) return;

        const newTask = await res.json();
        input.value = "";
        if (list) {
          list.appendChild(createTaskElement(newTask));
        }
      } catch (err) {
        console.error("Failed to create task:", err);
      }
    });
  }

  fetchTasks();
});
