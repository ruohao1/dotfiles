return {
  {
    "tpope/vim-fugitive",
    lazy = false,
    keys = {
      { "<leader>gg", "<cmd>Git<CR>", desc = "Git status" },
    },
  },
  {
    "lewis6991/gitsigns.nvim",
    event = { "BufReadPre", "BufNewFile" },
    cmd = "Gitsigns",
    opts = {
      on_attach = function(bufnr)
        local gs = require("gitsigns")
        local function map(mode, lhs, rhs, desc)
          vim.keymap.set(mode, lhs, rhs, { buffer = bufnr, silent = true, desc = desc })
        end

        map("n", "]h", "<cmd>Gitsigns nav_hunk next<CR>", "Next Git hunk")
        map("n", "[h", "<cmd>Gitsigns nav_hunk prev<CR>", "Previous Git hunk")
        map("n", "<leader>gp", gs.preview_hunk_inline, "Preview hunk inline")
        map("n", "<leader>gs", gs.stage_hunk, "Stage or unstage hunk")
        map("x", "<leader>gs", ":Gitsigns stage_hunk<CR>", "Stage or unstage selected lines")
        map("n", "<leader>gb", gs.blame_line, "Blame current line")
      end,
    },
  },
}
