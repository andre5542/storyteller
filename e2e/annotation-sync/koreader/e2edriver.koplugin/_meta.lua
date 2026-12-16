local _ = require("gettext")
return {
    name = "e2edriver",
    fullname = _("Storyteller sync test driver"),
    description = _([[Drives the Storyteller plugin for the emulator tests. Does nothing unless STORYTELLER_E2E_SCRIPT is set.]]),
}
