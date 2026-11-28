local M = {}

local enabled_servers = { "bashls", "gopls", "jsonls", "lua_ls", "pyright", "taplo", "yamlls" }

function M.servers()
  return vim.deepcopy(enabled_servers)
end

function M.setup()
  vim.lsp.enable(M.servers())
  vim.keymap.set("n", "gd", function()
    if #vim.lsp.get_clients({ bufnr = 0, method = "textDocument/definition" }) > 0 then
      return "<Cmd>lua vim.lsp.buf.definition()<CR>"
    end
    return "gd"
  end, { expr = true, desc = "Go to definition" })
end

return M
