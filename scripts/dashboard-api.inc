    undo: undo,
    redo: redo,
    check: function () { return CL.validate(model); },
    simulate: function (enabled) {
      setView({ edit: !enabled });
      if (enabled) { conn.type = 'sim'; connect(); }
    },
