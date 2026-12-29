/*---------------------------------------------------------------------------------------------
 *  VSCode Source Control view — P1 templates + behavior port.
 *
 *  Ported from Microsoft VSCode 1.151.1 (MIT), commit 5333c1dd678257d8b3d71cbd683e0923ad2d3d0d:
 *    src/vs/workbench/contrib/scm/browser/scmViewPane.ts (renderers, ListDelegate, SCMActionButton)
 *    src/vs/workbench/contrib/scm/browser/scmRepositoryRenderer.ts
 *    src/vs/workbench/contrib/scm/browser/scmInput.ts
 *    src/vs/workbench/contrib/scm/browser/media/scm.css
 *    extensions/git/src/actionButton.ts (action button precedence + sync/publish/commit titles)
 *    extensions/git/src/statusbar.ts (checkout + sync status bar actions)
 *    extensions/git/src/sourceControl.ts (groups order, placeholder, count)
 *    extensions/git/src/postCommitCommands.ts (commit primary/secondary commands)
 *    extensions/git/src/repository.ts (headLabel, syncLabel, syncTooltip)
 *    extensions/git/package.json (menus, commands, configuration defaults)
 *  See references/vscode-ui/SOURCE.md and THIRD_PARTY_NOTICES.md.
 *
 *  This component is standalone and does not touch git/worker code; P2 can feed it real
 *  SCM state and handlers.
 *--------------------------------------------------------------------------------------------*/
(function (root) {
  'use strict'

  const UI = (root.UINext = root.UINext || {})
  const P = UI.primitives
  const icons = UI.icons

  if (!P) throw new Error('UINext.primitives must be loaded before scm.js')

  const {
    create,
    clearNode,
    separator,
    showContextMenu,
    ActionBar,
    Toolbar,
    Button,
    ButtonWithDropdown,
    ProgressBar,
    VirtualList,
    focusSafely
  } = P

  const STATUS_LABELS = {
    U: 'Untracked',
    M: 'Modified',
    A: 'Added',
    D: 'Deleted',
    R: 'Renamed',
    C: 'Conflict'
  }

  const MERGE_GROUP_ID = 'merge'
  const INDEX_GROUP_ID = 'index'
  const WORKING_GROUP_ID = 'workingTree'
  const UNTRACKED_GROUP_ID = 'untracked'

  function statusLabel(status) {
    return STATUS_LABELS[status] || STATUS_LABELS.M
  }

  function compareFileNames(a, b) {
    const al = String(a).toLowerCase()
    const bl = String(b).toLowerCase()
    if (al < bl) return -1
    if (al > bl) return 1
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
  }

  function errorMessage(error) {
    if (!error) return 'Unknown error'
    if (typeof error === 'string') return error
    if (error.message) return String(error.message)
    return String(error)
  }

  function stop(e) {
    if (!e) return
    if (e.preventDefault) e.preventDefault()
    if (e.stopPropagation) e.stopPropagation()
  }

  function repoKindIcon(repo) {
    if (repo.icon) return repo.icon
    if (repo.kind === 'worktree') return 'worktree'
    if (repo.kind === 'submodule') return 'archive'
    return 'repo'
  }

  function fileIconFor(name) {
    const lower = String(name || '').toLowerCase()
    const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : ''
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp'].includes(ext)) return 'file-media'
    if (
      [
        'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'css', 'scss', 'less', 'html', 'htm', 'md', 'mdx',
        'yml', 'yaml', 'xml', 'py', 'go', 'rs', 'java', 'kt', 'c', 'cc', 'cpp', 'cxx', 'h', 'hpp', 'cs', 'rb',
        'php', 'sh', 'ps1', 'sql', 'vue', 'svelte'
      ].includes(ext)
    ) {
      return 'file-code'
    }
    return 'file'
  }

  // Converts the flat SCM resource list into a nested folder/file tree sorted with folders
  // first, then file names (SCMTreeSorter compareFileNames).
  function buildFileTree(items) {
    const root = { children: [], map: new Map() }
    for (const item of items || []) {
      if (!item || !item.path) continue
      const parts = String(item.path).split('/').filter(Boolean)
      let parent = root
      let acc = ''
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]
        acc = acc ? acc + '/' + part : part
        if (i === parts.length - 1) {
          parent.children.push({
            type: 'file',
            name: part,
            path: item.path,
            item,
            status: item.status || 'M'
          })
        } else {
          const key = 'd:' + part
          let folder = parent.map.get(key)
          if (!folder) {
            folder = { type: 'folder', name: part, path: acc, children: [], map: new Map() }
            parent.map.set(key, folder)
            parent.children.push(folder)
          }
          parent = folder
        }
      }
    }
    const sortNode = (node) => {
      node.children.sort((a, b) => {
        if (a.type !== b.type) return a.type === 'folder' ? -1 : 1
        return compareFileNames(a.name, b.name)
      })
      for (const child of node.children) {
        if (child.type === 'folder') sortNode(child)
      }
      if (node.map) node.map.clear()
      return node
    }
    sortNode(root)
    return root.children
  }

  class ScmView {
    constructor(container, options) {
      this.options = options || {}
      this.doc = (container && container.ownerDocument) || root.document
      this.handlers = this.options.handlers || {}
      this.state = this.options.state || { repos: [] }
      if (!Array.isArray(this.state.repos)) this.state.repos = []
      this.menuContainer = this.options.menuContainer || this.doc.body
      this.compactFolders = this.options.compactFolders !== false
      this.config = Object.assign(
        {
          enableSmartCommit: false,
          suggestSmartCommit: true,
          smartCommitChanges: 'all',
          alwaysShowStagedChangesResourceGroup: false,
          showCommitInput: true,
          showActionButton: { commit: true, publish: true, sync: true },
          countBadge: 'all',
          untrackedChanges: 'mixed'
        },
        this.options.config || {}
      )

      this.root = create(this.doc, 'div', 'scm-view')
      if (this.options.id) this.root.id = this.options.id
      container.appendChild(this.root)

      this._menu = null
      this._selectedKey = null
      this._progressShownForSync = false
      this.rows = []
      this.disposed = false

      if (this.options.paneHeader !== false) this._buildPaneHeader()

      this.progressSlot = create(this.doc, 'div', 'scm-progress-slot')
      this.root.appendChild(this.progressSlot)
      this.progressBar = new ProgressBar(this.progressSlot, { ariaLabel: 'Source Control' })
      this.progressBar.hide()

      this.treeContainer = create(this.doc, 'div', 'scm-tree-container')
      this.root.appendChild(this.treeContainer)
      this.list = new VirtualList(this.treeContainer, {
        role: 'tree',
        ariaLabel: 'Source Control Management',
        rowRole: 'treeitem',
        rowHeight: 22,
        renderRow: (row, index, item) => this._renderRow(row, index, item),
        onRowClick: (index, event, row) => this._handleRowClick(index, event, row),
        onRowContextMenu: (index, event, row) => this._handleRowContextMenu(index, event, row),
        onKeyDown: (event) => this._handleTreeKeyDown(event)
      })
      this.list.domNode.setAttribute('aria-label', 'Source Control Management')
      this.list.domNode.tabIndex = 0

      this.render()
    }

    _buildPaneHeader() {
      const header = create(this.doc, 'div', 'scm-pane-header')
      const title = create(this.doc, 'span', 'title')
      title.textContent = this.options.paneTitle || 'Source Control'
      header.appendChild(title)
      const actions = create(this.doc, 'div', 'actions title-actions')
      const toolbar = new Toolbar(actions, { orientation: 'horizontal', ariaLabel: 'Source Control actions' })
      toolbar.setActions([
        {
          id: 'scm.collapseAll',
          icon: 'collapse-all',
          tooltip: 'Collapse All Repositories',
          run: () => this.collapseAll()
        },
        {
          id: 'scm.views',
          icon: 'ellipsis',
          tooltip: 'Views and More Actions...',
          menu: () => [
            { id: 'view.expandAll', label: 'Expand All Repositories', group: '1_layout@1', run: () => this.expandAll() },
            { id: 'view.collapseAll', label: 'Collapse All Repositories', group: '1_layout@2', run: () => this.collapseAll() },
            separator(),
            {
              id: 'view.showRemoteBranches',
              label: 'Show Remote Branches',
              group: '2_options@1',
              checked: !!this.options.showRemoteBranches,
              run: () => {
                this.options.showRemoteBranches = !this.options.showRemoteBranches
                this._invoke('onStatus', 'Show Remote Branches: ' + (this.options.showRemoteBranches ? 'on' : 'off'))
              }
            }
          ]
        }
      ])
      header.appendChild(actions)
      this.root.appendChild(header)
    }

    // ------------------------------------------------------------------
    // State helpers / public API
    // ------------------------------------------------------------------
    getRepo(repoId) {
      return (this.state.repos || []).find((repo) => repo.id === repoId) || null
    }

    _repo(repoId) {
      return this.getRepo(repoId)
    }

    setState(state) {
      this.state = state || { repos: [] }
      if (!Array.isArray(this.state.repos)) this.state.repos = []
      this.render()
    }

    updateRepo(repoId, patch) {
      const repo = this._repo(repoId)
      if (!repo) return
      if (patch) Object.assign(repo, patch)
      this.render()
    }

    _invoke(name, ...args) {
      const fn = this.handlers[name]
      if (typeof fn === 'function') return fn.apply(this, args)
      return undefined
    }

    _hasChanges(repo) {
      return (repo.staged || []).length + (repo.changes || []).length + (repo.untracked || []).length > 0
    }

    // repositoryHasChangesToCommit from actionButton.ts with git package.json defaults:
    // enableSmartCommit=false, suggestSmartCommit=true -> working tree changes count too.
    _hasChangesToCommit(repo) {
      const resources = []
      const staged = repo.staged || []
      const changes = repo.changes || []
      const untracked = repo.untracked || []
      resources.push(...staged)
      if (
        (this.config.enableSmartCommit && this.config.smartCommitChanges === 'all') ||
        (!this.config.enableSmartCommit && this.config.suggestSmartCommit)
      ) {
        resources.push(...changes)
        if (this.config.untrackedChanges === 'mixed') resources.push(...untracked)
      }
      if (this.config.enableSmartCommit && this.config.smartCommitChanges === 'tracked') {
        resources.push(...changes.filter((item) => item.status !== 'U'))
      }
      return resources.length !== 0
    }

    _syncLabel(repo) {
      const head = repo.branch
      if (!head || !head.name || !head.commit || !head.upstream || !(head.ahead || head.behind)) return ''
      if (repo.readOnlyRemote) return `${head.behind || 0}↓`
      return `${head.behind || 0}↓ ${head.ahead || 0}↑`
    }

    _syncTooltip(repo) {
      const head = repo.branch
      if (!head || !head.name || !head.commit || !head.upstream || !(head.ahead || head.behind)) {
        return 'Synchronize Changes'
      }
      const upstream = head.upstream
      const remote = upstream.remote || head.remote || 'origin'
      const name = upstream.name || head.name
      if (repo.readOnlyRemote || !head.ahead) {
        return `Pull ${head.behind || 0} commits from ${remote}/${name}`
      }
      if (!head.behind) return `Push ${head.ahead} commits to ${remote}/${name}`
      return `Pull ${head.behind} and push ${head.ahead} commits between ${remote}/${name}`
    }

    _groupsFor(repo) {
      return [
        { id: MERGE_GROUP_ID, label: 'Merge Changes', items: repo.merge || [] },
        { id: INDEX_GROUP_ID, label: 'Staged Changes', items: repo.staged || [] },
        { id: WORKING_GROUP_ID, label: 'Changes', items: repo.changes || [] },
        { id: UNTRACKED_GROUP_ID, label: 'Untracked Changes', items: repo.untracked || [] }
      ]
    }

    // ------------------------------------------------------------------
    // Rendering: flatten rows for the virtual tree
    // ------------------------------------------------------------------
    _buildRows() {
      const rows = []
      for (const repo of this.state.repos) {
        rows.push({ type: 'repo', repo, depth: 1, height: 22, key: repo.id + ':repo' })
        if (repo.expanded === false) continue
        if (repo.showInput !== false && this.config.showCommitInput) {
          rows.push({ type: 'input', repo, depth: 2, height: 36, key: repo.id + ':input' })
        }
        if (repo.validation) {
          const lines = Math.max(1, Math.ceil(String(repo.validation.text || '').length / 46))
          rows.push({ type: 'validation', repo, depth: 2, height: 30 + (lines - 1) * 16, key: repo.id + ':validation' })
        }
        if (repo.notice) {
          const lines = Math.max(1, Math.ceil(String(repo.notice.text || '').length / 46))
          rows.push({
            type: 'banner',
            repo,
            depth: 2,
            height: (repo.notice.type === 'error' ? 42 : 32) + (lines - 1) * 16,
            key: repo.id + ':banner'
          })
        }
        const actionButton = this.computeActionButton(repo)
        if (actionButton) {
          rows.push({ type: 'actionButton', repo, depth: 2, height: 36, button: actionButton, key: repo.id + ':actionButton' })
        }
        for (const group of this._groupsFor(repo)) {
          const visible =
            group.items.length > 0 ||
            (group.id === INDEX_GROUP_ID && (repo.alwaysShowStaged || this.config.alwaysShowStagedChangesResourceGroup))
          if (!visible) continue
          const collapsed = !!(repo.collapsedGroups && repo.collapsedGroups[group.id])
          rows.push({
            type: 'group',
            repo,
            group,
            depth: 2,
            height: 22,
            collapsed,
            key: repo.id + ':group:' + group.id
          })
          if (collapsed) continue
          const tree = buildFileTree(group.items)
          this._flattenNodes(tree, 3, repo, group, rows)
        }
      }
      return rows
    }

    _flattenNodes(nodes, depth, repo, group, rows) {
      for (const node of nodes) {
        if (node.type === 'folder') {
          let label = node.name
          let tail = node
          if (this.compactFolders) {
            while (tail.children.length === 1 && tail.children[0].type === 'folder') {
              tail = tail.children[0]
              label += ' / ' + tail.name
            }
          }
          const folderKey = group.id + ':' + node.path
          const collapsed = !!(repo.collapsedFolders && repo.collapsedFolders[repo.id + ':' + folderKey])
          rows.push({
            type: 'folder',
            repo,
            group,
            node,
            tail,
            depth,
            height: 22,
            label,
            collapsed,
            folderKey,
            key: repo.id + ':folder:' + folderKey
          })
          if (!collapsed) this._flattenNodes(tail.children, depth + 1, repo, group, rows)
        } else {
          rows.push({
            type: 'file',
            repo,
            group,
            node,
            depth,
            height: 22,
            key: repo.id + ':file:' + group.id + ':' + node.path
          })
        }
      }
    }

    render() {
      if (this.disposed) return
      this.rows = this._buildRows()
      this.list.setItems(this.rows, (row) => row.height)
      if (this._selectedKey) {
        const index = this.rows.findIndex((row) => row.key === this._selectedKey)
        if (index >= 0) {
          this.list.setSelection([index])
          this.list.setFocused(index)
        }
      }
      const syncing = (this.state.repos || []).some((repo) => repo.syncing)
      if (syncing && !this._progressShownForSync) {
        this._progressShownForSync = true
        this.progressBar.show()
        this.progressBar.infinite()
      } else if (!syncing && this._progressShownForSync) {
        this._progressShownForSync = false
        this.progressBar.stop()
        this.progressBar.hide()
      }
    }

    _renderRow(row, index, data) {
      const doc = this.doc
      const indentSize = 8 + (data.depth - 1) * 8
      const tlRow = create(doc, 'div', 'monaco-tl-row')
      const indent = create(doc, 'div', 'monaco-tl-indent')
      indent.style.width = Math.max(0, indentSize + 8 - 16) + 'px'
      const guides = Math.max(0, data.depth - 1)
      for (let i = 0; i < guides; i++) {
        const guide = create(doc, 'div', 'indent-guide')
        guide.style.width = '8px'
        if (i === guides - 1) guide.classList.add('active')
        indent.appendChild(guide)
      }
      const twistie = create(doc, 'div', 'monaco-tl-twistie')
      twistie.style.paddingLeft = indentSize + 'px'
      const contents = create(doc, 'div', 'monaco-tl-contents')
      tlRow.appendChild(indent)
      tlRow.appendChild(twistie)
      tlRow.appendChild(contents)
      row.appendChild(tlRow)
      row.setAttribute('aria-level', String(data.depth))

      const hasTwistie = data.type === 'repo' || data.type === 'group' || data.type === 'folder'
      const collapsed =
        data.type === 'repo'
          ? data.repo.expanded === false
          : data.type === 'group'
            ? !!data.collapsed
            : data.type === 'folder'
              ? !!data.collapsed
              : false
      const twistieHidden =
        data.type === 'input' || data.type === 'actionButton' || data.type === 'banner' || data.type === 'validation'
      if (twistieHidden) {
        twistie.classList.add('force-no-twistie')
      } else if (hasTwistie) {
        twistie.classList.add('codicon', 'codicon-tree-item-expanded', 'collapsible')
        twistie.classList.toggle('collapsed', collapsed)
        row.setAttribute('aria-expanded', String(!collapsed))
        twistie.addEventListener('click', (e) => {
          stop(e)
          this._toggleCollapse(data)
        })
      }
      // Non-collapsible file rows keep the (empty) twistie space, as in VSCode Tree.

      switch (data.type) {
        case 'repo':
          this._renderRepoRow(contents, data)
          break
        case 'input':
          this._renderInputRow(row, contents, data)
          break
        case 'actionButton':
          this._renderActionButtonRow(row, contents, data)
          break
        case 'banner':
          this._renderBannerRow(contents, data)
          break
        case 'validation':
          this._renderValidationRow(contents, data)
          break
        case 'group':
          this._renderGroupRow(contents, data)
          break
        case 'folder':
          this._renderFolderRow(contents, data)
          break
        case 'file':
          this._renderFileRow(contents, data)
          break
        default:
          break
      }
    }

    // ------------------------------------------------------------------
    // Row renderers (SCM templates)
    // ------------------------------------------------------------------
    _renderRepoRow(contents, data) {
      const repo = data.repo
      const doc = this.doc
      const provider = create(doc, 'div', 'scm-provider')
      const icon = create(doc, 'span', 'icon codicon codicon-' + repoKindIcon(repo))
      icon.setAttribute('aria-hidden', 'true')
      provider.appendChild(icon)

      const label = create(doc, 'div', 'monaco-icon-label')
      const labelContainer = create(doc, 'div', 'monaco-icon-label-container')
      const nameContainer = create(doc, 'span', 'monaco-icon-name-container')
      const name = create(doc, 'a', 'label-name')
      name.textContent = repo.name || ''
      nameContainer.appendChild(name)
      labelContainer.appendChild(nameContainer)
      label.appendChild(labelContainer)
      provider.appendChild(label)
      const labelTitle = repo.root ? `${repo.name}: ${repo.root}` : repo.name
      label.title = labelTitle
      name.title = labelTitle

      const actions = create(doc, 'div', 'actions')
      const toolbar = new Toolbar(actions, {
        orientation: 'horizontal',
        ariaLabel: 'Source Control actions',
        menuContainer: this.menuContainer
      })
      toolbar.setActions(this._repoHeaderActions(repo))
      provider.appendChild(actions)

      const count = create(doc, 'div', 'count hidden')
      count.dataset.count = '0'
      provider.appendChild(count)

      contents.appendChild(provider)
    }

    _renderInputRow(row, contents, data) {
      const repo = data.repo
      const doc = this.doc
      const branch = repo.branch || {}
      const branchName = branch.name || (branch.commit ? String(branch.commit).slice(0, 8) : '')
      const placeholder = branchName
        ? `Message (Ctrl+Enter to commit on "${branchName}")`
        : 'Message (Ctrl+Enter to commit)'
      const scmInput = create(doc, 'div', 'scm-input')
      const editor = create(
        doc,
        'div',
        'scm-editor' + (repo.validation ? ' validation-' + repo.validation.type : '')
      )
      const editorContainer = create(doc, 'div', 'scm-editor-container')
      const textarea = create(doc, 'textarea', 'scm-commit-textarea')
      textarea.rows = 1
      textarea.placeholder = placeholder
      textarea.setAttribute('aria-label', placeholder)
      textarea.value = repo.message || ''
      textarea.disabled = !!repo.committing || repo.inputEnabled === false
      if (repo.validation) editor.title = repo.validation.text || ''
      const autoResize = () => {
        if (!textarea.scrollHeight) return
        const next = Math.max(24, Math.min(96, textarea.scrollHeight))
        const changed = textarea.style.height !== next + 'px'
        textarea.style.height = next + 'px'
        if (changed) {
          const rowIndex = this.rows.indexOf(data)
          if (rowIndex >= 0) {
            const height = Math.max(36, next + 14)
            data.height = height
            this.list.updateHeight(rowIndex, height)
          }
        }
      }
      textarea.addEventListener('input', () => {
        repo.message = textarea.value
        if (repo.validation) {
          repo.validation = null
          editor.classList.remove('validation-info', 'validation-warning', 'validation-error')
          editor.removeAttribute('title')
          const hadValidationRow = this.rows.some(
            (rowData) => rowData.type === 'validation' && rowData.repo === repo
          )
          if (hadValidationRow) {
            this.render()
            this._focusCommitInput(repo)
            return
          }
        }
        autoResize()
      })
      textarea.addEventListener('focus', () => editor.classList.add('synthetic-focus'))
      textarea.addEventListener('blur', () => editor.classList.remove('synthetic-focus'))
      textarea.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          stop(e)
          this.commit(repo.id, 'smart')
        }
      })
      editorContainer.appendChild(textarea)
      autoResize()
      editor.appendChild(editorContainer)

      const toolbarContainer = create(doc, 'div', 'scm-editor-toolbar')
      const toolbar = new Toolbar(toolbarContainer, {
        orientation: 'horizontal',
        ariaLabel: 'Source Control input actions',
        menuContainer: this.menuContainer
      })
      toolbar.setActions([
        {
          id: 'scm.generateCommitMessage',
          icon: 'sparkle',
          tooltip: 'Generate Commit Message',
          run: () => this.generateMessage(repo.id)
        }
      ])
      editor.appendChild(toolbarContainer)
      scmInput.appendChild(editor)
      contents.appendChild(scmInput)
    }

    _renderActionButtonRow(row, contents, data) {
      row.classList.add('cursor-default', 'force-no-hover')
      const repo = data.repo
      const btn = data.button
      const doc = this.doc
      const container = create(doc, 'div', 'button-container')
      if (btn.secondaryItems && btn.secondaryItems.length) {
        new ButtonWithDropdown(container, {
          label: btn.label,
          title: btn.tooltip,
          ariaLabel: btn.tooltip,
          disabled: !btn.enabled,
          actions: btn.secondaryItems,
          addPrimaryActionToDropdown: false,
          dropdownTitle: 'More Commit Actions...',
          menuContainer: this.menuContainer,
          onClick: () => this.commit(repo.id, 'smart')
        })
      } else {
        new Button(container, {
          label: btn.label,
          shortLabel: btn.shortLabel,
          supportShortLabel: !!btn.shortLabel,
          title: btn.tooltip,
          ariaLabel: btn.tooltip,
          disabled: !btn.enabled,
          onClick: () => this._runActionButton(repo, btn)
        })
      }
      contents.appendChild(container)
    }

    _renderBannerRow(contents, data) {
      const notice = data.repo.notice
      if (!notice) return
      const doc = this.doc
      const isError = notice.type === 'error'
      const el = create(doc, 'div', isError ? 'scm-error-banner' : 'scm-status-banner ' + (notice.type || 'success'))
      if (isError) el.setAttribute('role', 'alert')
      const icon = create(doc, 'span', 'codicon codicon-' + (isError ? 'error' : 'pass'))
      icon.setAttribute('aria-hidden', 'true')
      el.appendChild(icon)
      const text = create(doc, 'span', 'scm-banner-text')
      text.textContent = notice.text || ''
      el.appendChild(text)
      contents.appendChild(el)
    }

    _renderValidationRow(contents, data) {
      const validation = data.repo.validation
      if (!validation) return
      const doc = this.doc
      const rowEl = create(doc, 'div', 'scm-validation-row')
      const container = create(
        doc,
        'div',
        'scm-editor-validation-container validation-' + (validation.type || 'warning')
      )
      const message = create(doc, 'div', 'scm-editor-validation')
      const p = create(doc, 'p')
      p.textContent = validation.text || ''
      message.appendChild(p)
      container.appendChild(message)
      rowEl.appendChild(container)
      contents.appendChild(rowEl)
    }

    _renderGroupRow(contents, data) {
      const repo = data.repo
      const group = data.group
      const doc = this.doc
      const el = create(doc, 'div', 'resource-group')
      const name = create(doc, 'span', 'name')
      name.textContent = group.label
      const actions = create(doc, 'div', 'actions')
      const toolbar = new Toolbar(actions, {
        orientation: 'horizontal',
        ariaLabel: group.label + ' actions',
        menuContainer: this.menuContainer
      })
      toolbar.setActions(this._groupActions(repo, group))
      const count = create(doc, 'div', 'count')
      const badge = create(doc, 'span', 'monaco-count-badge')
      badge.textContent = String(group.items.length)
      count.appendChild(badge)
      el.appendChild(name)
      el.appendChild(actions)
      el.appendChild(count)
      contents.appendChild(el)
    }

    _renderResourceLabel(contents, data, options) {
      const doc = this.doc
      const repo = data.repo
      const isFolder = data.type === 'folder'
      const status = isFolder ? null : data.node.status || 'M'
      const resource = create(doc, 'div', 'resource' + (isFolder ? ' folder' : ' status-' + status))
      resource.classList.toggle('faded', !!data.node.faded)
      const name = create(doc, 'div', 'name')
      const iconLabel = create(doc, 'div', 'monaco-icon-label')
      const icon = create(
        doc,
        'span',
        'monaco-icon-label-iconpath codicon codicon-' + (isFolder ? (data.collapsed ? 'folder' : 'folder-opened') : options.icon)
      )
      icon.setAttribute('aria-hidden', 'true')
      iconLabel.appendChild(icon)

      const labelContainer = create(doc, 'div', 'monaco-icon-label-container')
      const nameContainer = create(doc, 'span', 'monaco-icon-name-container')
      const labelName = create(doc, 'a', 'label-name')
      labelName.textContent = isFolder ? data.label : data.node.name
      nameContainer.appendChild(labelName)
      labelContainer.appendChild(nameContainer)
      iconLabel.appendChild(labelContainer)
      const pathText = data.node.path || ''
      const tooltip = isFolder ? pathText : `${pathText} (${statusLabel(status)})`
      iconLabel.title = tooltip
      labelName.title = tooltip

      if (!isFolder) {
        const badge = create(doc, 'span', 'monaco-decoration-badge-content status-' + status)
        badge.title = statusLabel(status)
        const last = create(doc, 'span', 'monaco-decoration-badge-last-character')
        last.textContent = status
        badge.appendChild(last)
        // Badge sits after the hover actions so it stays aligned at the trailing edge.
        iconLabel.appendChild(badge)
      }

      const actions = create(doc, 'div', 'actions')
      const toolbar = new Toolbar(actions, {
        orientation: 'horizontal',
        ariaLabel: (isFolder ? data.label : data.node.name) + ' actions',
        menuContainer: this.menuContainer
      })
      toolbar.setActions(this._resourceActions(repo, data))
      if (!isFolder) iconLabel.insertBefore(actions, iconLabel.lastChild)
      else iconLabel.appendChild(actions)

      name.appendChild(iconLabel)
      resource.appendChild(name)
      contents.appendChild(resource)
    }

    _renderFolderRow(contents, data) {
      this._renderResourceLabel(contents, data, { icon: null })
    }

    _renderFileRow(contents, data) {
      this._renderResourceLabel(contents, data, { icon: fileIconFor(data.node.name) })
    }

    // ------------------------------------------------------------------
    // Row contents / templates
    // ------------------------------------------------------------------
    _repoHeaderActions(repo) {
      const branch = repo.branch || {}
      const doc = this.doc
      const dirtyWorking = (repo.changes || []).length + (repo.untracked || []).length
      const dirtyStaged = (repo.staged || []).length
      const busy = !!repo.checkingOut || !!repo.syncing || !!repo.committing

      // 1) Checkout status bar action (extensions/git/src/statusbar.ts CheckoutStatusBar)
      let branchIcon
      if (repo.checkingOut) branchIcon = 'loading~spin'
      else if (branch.name) {
        if (dirtyStaged) branchIcon = 'git-branch-staged-changes'
        else if (dirtyWorking) branchIcon = 'git-branch-changes'
        else branchIcon = 'git-branch'
      } else if (branch.commit) branchIcon = 'git-commit'
      else branchIcon = null
      let branchLabel = ''
      if (branch.name) {
        branchLabel =
          branch.name +
          (dirtyWorking > 0 ? '*' : '') +
          (dirtyStaged > 0 ? '+' : '') +
          (repo.mergeInProgress || repo.rebaseInProgress ? '!' : '')
      } else if (branch.commit) {
        branchLabel = String(branch.commit).slice(0, 8)
      }
      const checkoutEnabled = !busy && !!branchLabel
      const checkoutTooltip = repo.checkingOut
        ? 'Checking Out Branch/Tag...'
        : repo.committing
          ? 'Committing Changes...'
          : repo.syncing
            ? 'Synchronizing Changes...'
            : 'Checkout Branch/Tag...'
      const checkoutLabel = (branchIcon ? '$(' + branchIcon + ')' : '') + (branchLabel ? ' ' + branchLabel : '')
      const branchAction = {
        id: 'git.checkout',
        statusBarAction: true,
        label: checkoutLabel,
        tooltip: branchLabel ? `${branchLabel}, ${checkoutTooltip}` : checkoutTooltip,
        enabled: checkoutEnabled,
        run: (action, context, event) => {
          const anchor = (event && event.currentTarget) || null
          this._openBranchMenu(repo, anchor)
        }
      }

      // 2) Sync status bar action (extensions/git/src/statusbar.ts SyncStatusBar)
      let syncIcon = 'sync'
      let syncText = ''
      let syncCommand = false
      let syncTooltip = ''
      if (branch.name && branch.commit) {
        if (branch.upstream) {
          if (branch.ahead || branch.behind) syncText = this._syncLabel(repo)
          syncCommand = true
          syncTooltip = this._syncTooltip(repo)
        } else {
          syncIcon = 'cloud-upload'
          syncCommand = true
          syncTooltip = 'Publish Branch'
        }
      }
      if (repo.checkingOut) {
        syncCommand = false
        syncTooltip = 'Checking Out Changes...'
      }
      if (repo.committing) {
        syncCommand = false
        syncTooltip = 'Committing Changes...'
      }
      if (repo.syncing) {
        syncIcon = 'sync~spin'
        syncCommand = false
        syncTooltip = 'Synchronizing Changes...'
      }
      const syncAction = {
        id: 'git.sync',
        statusBarAction: true,
        label: '$(' + syncIcon + ')' + (syncText ? ' ' + syncText : ''),
        tooltip: syncTooltip || undefined,
        enabled: syncCommand,
        run: () => this.sync(repo.id)
      }

      // 3) scm/title navigation group: git.refresh + extension-contributed graph action.
      const refreshAction = {
        id: 'git.refresh',
        icon: repo.refreshing ? 'refresh~spin' : 'refresh',
        tooltip: repo.refreshing ? 'Refreshing...' : 'Refresh',
        enabled: !busy && !repo.refreshing,
        run: () => this.refresh(repo.id)
      }
      const graphAction = {
        id: 'git-graph.view',
        icon: 'graph',
        tooltip: 'View Git Graph (git log)',
        enabled: true,
        run: () => this._invoke('onViewGitGraph', repo, this)
      }
      // 4) Overflow `...` menu.
      const moreAction = {
        id: 'scm.more',
        icon: 'ellipsis',
        tooltip: 'More Actions...',
        enabled: true,
        menu: () => this._moreMenuItems(repo)
      }
      return [branchAction, syncAction, refreshAction, graphAction, moreAction]
    }

    _groupActions(repo, group) {
      const hasItems = group.items.length > 0
      if (group.id === INDEX_GROUP_ID) {
        return [
          {
            id: 'git.unstageAll',
            icon: 'remove',
            tooltip: 'Unstage All Changes',
            enabled: hasItems,
            run: () => this.unstageAll(repo.id, group.id)
          }
        ]
      }
      const stageAction = {
        id: group.id === UNTRACKED_GROUP_ID ? 'git.stageAllUntracked' : 'git.stageAll',
        icon: 'add',
        tooltip: 'Stage All Changes',
        enabled: hasItems,
        run: () => this.stageAll(repo.id, group.id)
      }
      const discardAction = {
        id: group.id === UNTRACKED_GROUP_ID ? 'git.cleanAllUntracked' : 'git.cleanAll',
        icon: 'discard',
        tooltip: 'Discard All Changes',
        enabled: hasItems,
        run: () => this.discardAll(repo.id, group.id)
      }
      return [discardAction, stageAction]
    }

    _resourceActions(repo, data) {
      const groupId = data.group.id
      const path = data.type === 'folder' ? data.node.path : data.node.path
      const isFolder = data.type === 'folder'
      if (groupId === INDEX_GROUP_ID) {
        return [
          {
            id: 'git.unstage',
            icon: 'remove',
            tooltip: 'Unstage Changes',
            enabled: true,
            run: () => this.unstage(repo.id, path)
          }
        ]
      }
      const actions = [
        {
          id: 'git.clean',
          icon: 'discard',
          tooltip: 'Discard Changes',
          enabled: true,
          run: () => this.discard(repo.id, path, groupId, isFolder)
        },
        {
          id: 'git.stage',
          icon: 'add',
          tooltip: 'Stage Changes',
          enabled: true,
          run: () => this.stage(repo.id, path, groupId, isFolder)
        }
      ]
      return actions
    }

    // Menu actions for `...` (groups, order, enabled, checked, icon, keybinding, submenu).
    _moreMenuItems(repo) {
      const branch = repo.branch || {}
      const hasChanges = this._hasChanges(repo)
      const hasStaged = (repo.staged || []).length > 0
      const busy = !!repo.refreshing || !!repo.syncing || !!repo.committing || !!repo.checkingOut
      const hasRemote = !!branch.upstream || (repo.remotes && repo.remotes.length > 0)
      const aheadBehind = !!branch.upstream && ((branch.ahead || 0) > 0 || (branch.behind || 0) > 0)
      return [
        {
          id: 'git.commitAll',
          label: 'Commit All Changes',
          group: '1_changes@1',
          icon: 'check',
          keybinding: 'Ctrl+Enter',
          enabled: hasChanges && !repo.committing,
          run: () => this.commit(repo.id, 'all')
        },
        {
          id: 'git.commitStaged',
          label: 'Commit Staged Changes',
          group: '1_changes@2',
          icon: 'check',
          enabled: hasStaged && !repo.committing,
          run: () => this.commit(repo.id, 'staged')
        },
        {
          id: 'git.cleanAll',
          label: 'Discard All Changes',
          group: '1_changes@3',
          icon: 'discard',
          enabled: hasChanges,
          danger: true,
          run: () => this.discardAll(repo.id, WORKING_GROUP_ID)
        },
        {
          id: 'git.fetch',
          label: 'Fetch',
          group: '2_sync@1',
          icon: 'git-fetch',
          enabled: hasRemote && !busy,
          run: () => this._syncLike(repo.id, 'Fetch', this._syncTooltip(repo))
        },
        {
          id: 'git.pull',
          label: 'Pull',
          group: '2_sync@2',
          icon: 'cloud-download',
          enabled: !!branch.upstream && (branch.behind || 0) > 0 && !busy,
          run: () => this.sync(repo.id)
        },
        {
          id: 'git.push',
          label: 'Push',
          group: '2_sync@3',
          icon: 'cloud-upload',
          enabled: !!branch.upstream && (branch.ahead || 0) > 0 && !busy,
          run: () => this.sync(repo.id)
        },
        {
          id: 'git.sync',
          label: 'Synchronize Changes',
          group: '2_sync@4',
          icon: 'sync',
          enabled: aheadBehind && !busy,
          run: () => this.sync(repo.id)
        },
        {
          id: 'git.stash',
          label: 'Stash',
          group: '3_view@1',
          icon: 'archive',
          actions: [
            {
              id: 'git.stashAll',
              label: 'Stash All Changes',
              icon: 'archive',
              enabled: hasChanges,
              run: () => this._invoke('onStatus', 'Stashed all changes (demo)')
            },
            {
              id: 'git.stashStaged',
              label: 'Stash Staged Changes',
              icon: 'archive',
              enabled: hasStaged,
              run: () => this._invoke('onStatus', 'Stashed staged changes (demo)')
            },
            separator(),
            {
              id: 'git.stashPop',
              label: 'Pop Latest Stash',
              icon: 'arrow-up',
              enabled: (repo.stashCount || 0) > 0,
              run: () => this._invoke('onStatus', 'Popped latest stash (demo)')
            }
          ]
        },
        {
          id: 'git.showRemoteBranches',
          label: 'Show Remote Branches',
          group: '3_view@2',
          checked: !!repo.showRemoteBranches,
          run: () => {
            repo.showRemoteBranches = !repo.showRemoteBranches
            this.render()
          }
        },
        {
          id: 'git.showStagedChanges',
          label: 'Always Show Staged Changes',
          group: '3_view@3',
          checked: !!repo.alwaysShowStaged,
          run: () => {
            repo.alwaysShowStaged = !repo.alwaysShowStaged
            this.render()
          }
        },
        {
          id: 'git.viewGraph',
          label: 'View Git Graph (git log)',
          group: '4_navigation@1',
          icon: 'graph',
          run: () => this._invoke('onViewGitGraph', repo, this)
        },
        {
          id: 'git.refresh',
          label: 'Refresh',
          group: '4_navigation@2',
          icon: 'refresh',
          keybinding: 'F5',
          enabled: !busy && !repo.refreshing,
          run: () => this.refresh(repo.id)
        },
        {
          id: 'git.showOutput',
          label: 'Show Git Output',
          group: '4_navigation@3',
          icon: 'output',
          run: () => this._invoke('onStatus', 'Show Git Output (demo)')
        }
      ]
    }

    _branchMenuItems(repo) {
      const branches = (repo.branches || []).slice()
      if (!branches.length && repo.branch && repo.branch.name) {
        branches.push({ name: repo.branch.name, current: true })
      }
      const items = branches.map((branch, index) => ({
        id: 'git.checkout.' + branch.name,
        label: branch.name + (branch.remote ? ' (remote)' : ''),
        group: '1_local@' + (index + 1),
        icon: branch.remote ? 'cloud' : 'git-branch',
        checked: !!branch.current,
        enabled: !branch.current,
        run: () => {
          if (branch.current) return
          repo.branch = Object.assign({}, repo.branch, { name: branch.name })
          this._invoke('onStatus', 'Checked out ' + branch.name + ' (demo)')
          this.render()
        }
      }))
      items.push({
        id: 'git.checkout.tag',
        label: 'Checkout Branch/Tag...',
        group: '2_more@1',
        icon: 'search',
        run: () => this._invoke('onStatus', 'Checkout Branch/Tag... (demo)')
      })
      items.push({
        id: 'git.createBranch',
        label: 'Create Branch...',
        group: '2_more@2',
        icon: 'add',
        run: () => this._invoke('onStatus', 'Create Branch... (demo)')
      })
      return items
    }

    _openBranchMenu(repo, anchor) {
      if (!anchor) return
      const controller = showContextMenu({
        anchor,
        items: this._branchMenuItems(repo),
        context: repo,
        container: this.menuContainer,
        ariaLabel: 'Checkout Branch/Tag...',
        onAction: (item, event) => {
          if (typeof item.run === 'function') item.run(item, event)
        },
        onHide: () => {
          if (this._menu === controller) this._menu = null
        }
      })
      this._menu = controller
    }

    _contextMenuForRow(repo, data, event) {
      const doc = this.doc
      const anchor = { x: event.clientX || 0, y: event.clientY || 0 }
      let items = []
      if (data.type === 'file' || data.type === 'folder') {
        const path = data.node.path
        const groupId = data.group.id
        const name = data.type === 'folder' ? data.label : data.node.name
        const stageItem = groupId === INDEX_GROUP_ID
          ? { id: 'git.unstage', label: 'Unstage Changes', group: '2_modification@1', icon: 'remove', run: () => this.unstage(repo.id, path) }
          : { id: 'git.stage', label: 'Stage Changes', group: '2_modification@1', icon: 'add', run: () => this.stage(repo.id, path, groupId, data.type === 'folder') }
        const cleanItem = groupId === INDEX_GROUP_ID
          ? null
          : { id: 'git.clean', label: 'Discard Changes', group: '2_modification@2', icon: 'discard', danger: true, run: () => this.discard(repo.id, path, groupId, data.type === 'folder') }
        items = [
          { id: 'git.openChange', label: 'Open Changes', group: '1_open@1', icon: 'compare-changes', run: () => this._invoke('onOpenFile', repo, data.node.item || data.node, data) },
          { id: 'git.openFile', label: 'Open File', group: '1_open@2', icon: 'file', run: () => this._invoke('onOpenFile', repo, data.node.item || data.node, data) },
          stageItem,
          cleanItem
        ].filter(Boolean)
        items.push({ id: 'git.reveal', label: 'Reveal in File Explorer', group: '3_view@1', icon: 'folder-opened', run: () => this._invoke('onStatus', 'Reveal ' + name + ' (demo)') })
        items.push({ id: 'git.copyPath', label: 'Copy Path', group: '4_copy@1', icon: 'copy', run: () => this._invoke('onStatus', 'Copied path: ' + path) })
      } else if (data.type === 'group') {
        if (data.group.id === INDEX_GROUP_ID) {
          items = [
            {
              id: 'git.unstageAll',
              label: 'Unstage All Changes',
              group: '1_modification@1',
              icon: 'remove',
              enabled: data.group.items.length > 0,
              run: () => this.unstageAll(repo.id)
            }
          ]
        } else {
          items = [
            {
              id: 'git.stageAll',
              label: 'Stage All Changes',
              group: '1_modification@1',
              icon: 'add',
              enabled: data.group.items.length > 0,
              run: () => this.stageAll(repo.id, data.group.id)
            },
            {
              id: 'git.cleanAll',
              label: 'Discard All Changes',
              group: '1_modification@2',
              icon: 'discard',
              enabled: data.group.items.length > 0,
              danger: true,
              run: () => this.discardAll(repo.id, data.group.id)
            }
          ]
        }
      } else {
        return
      }
      const controller = showContextMenu({
        anchor,
        items,
        context: data,
        container: this.menuContainer,
        ariaLabel: 'Source Control',
        onAction: (item, ev) => {
          if (typeof item.run === 'function') item.run(item, ev)
        },
        onHide: () => {
          if (this._menu === controller) this._menu = null
        }
      })
      this._menu = controller
      return doc
    }

    // ------------------------------------------------------------------
    // Action button descriptor (extensions/git/src/actionButton.ts)
    // ------------------------------------------------------------------
    computeActionButton(repo) {
      if (!repo.branch) return undefined
      const show = this.config.showActionButton || {}
      let button
      if (this._hasChangesToCommit(repo)) {
        button = show.commit !== false ? this._commitActionButton(repo) : undefined
      }
      if (!button) {
        const branch = repo.branch
        if (show.publish !== false && branch.name && !branch.upstream) {
          button = this._publishActionButton(repo)
        }
      }
      if (!button) {
        const branch = repo.branch
        if (show.sync !== false && branch.upstream && ((branch.ahead || 0) > 0 || (branch.behind || 0) > 0)) {
          button = this._syncActionButton(repo)
        }
      }
      if (!button && show.commit !== false) button = this._commitActionButton(repo)
      return button
    }

    _commitActionButton(repo) {
      const branch = repo.branch || {}
      const committing = !!repo.committing
      const tooltip = committing
        ? 'Committing Changes...'
        : branch.name
          ? `Commit Changes on "${branch.name}"`
          : 'Commit Changes'
      return {
        kind: 'commit',
        label: '$(check) Commit',
        tooltip,
        enabled: this._hasChangesToCommit(repo) && !committing,
        secondaryItems: [
          {
            id: 'git.commit',
            label: 'Commit',
            group: '1_commit@1',
            icon: 'check',
            run: () => this.commit(repo.id, 'all')
          },
          {
            id: 'git.commitAmend',
            label: 'Commit (Amend)',
            group: '1_commit@2',
            icon: 'check',
            run: () => this.commit(repo.id, 'amend')
          },
          {
            id: 'git.commitPush',
            label: 'Commit & Push',
            group: '2_post@1',
            icon: 'arrow-up',
            run: () => this._commitThen(repo.id, 'push')
          },
          {
            id: 'git.commitSync',
            label: 'Commit & Sync',
            group: '2_post@2',
            icon: 'sync',
            run: () => this._commitThen(repo.id, 'sync')
          }
        ]
      }
    }

    _publishActionButton(repo) {
      const branch = repo.branch || {}
      const syncing = !!repo.syncing
      const label = (syncing ? '$(sync~spin)' : '$(cloud-upload)') + ' Publish Branch'
      const tooltip = syncing
        ? branch.name
          ? `Publishing Branch "${branch.name}"...`
          : 'Publishing Branch...'
        : branch.name
          ? `Publish Branch "${branch.name}"`
          : 'Publish Branch'
      return {
        kind: 'publish',
        label,
        tooltip,
        enabled: !repo.checkingOut && !syncing
      }
    }

    _syncActionButton(repo) {
      const branch = repo.branch || {}
      const syncing = !!repo.syncing
      const icon = syncing ? '$(sync~spin)' : '$(sync)'
      const behind = branch.behind ? ` ${branch.behind}$(arrow-down)` : ''
      const ahead = branch.ahead ? ` ${branch.ahead}$(arrow-up)` : ''
      return {
        kind: 'sync',
        label: `${icon} Sync Changes${behind}${ahead}`,
        shortLabel: `${icon}${behind}${ahead}`,
        tooltip: syncing ? 'Synchronizing Changes...' : this._syncTooltip(repo),
        enabled: !repo.checkingOut && !syncing
      }
    }

    _runActionButton(repo, btn) {
      if (btn.kind === 'commit') this.commit(repo.id, 'smart')
      else if (btn.kind === 'sync') this.sync(repo.id)
      else if (btn.kind === 'publish') this.sync(repo.id, { publish: true })
    }

    // ------------------------------------------------------------------
    // Operations (refresh / sync / commit)
    // ------------------------------------------------------------------
    async refresh(repoId) {
      const repo = this._repo(repoId)
      if (!repo || repo.refreshing || repo.syncing || repo.committing || repo.checkingOut) return
      repo.refreshing = true
      repo.notice = null
      this.render()
      try {
        const patch = await this._invoke('onRefresh', repo, this)
        if (patch && typeof patch === 'object') Object.assign(repo, patch)
        this._invoke('onStatus', 'Refreshed ' + repo.name)
      } catch (error) {
        repo.notice = { type: 'error', text: 'Refresh failed: ' + errorMessage(error) }
      } finally {
        repo.refreshing = false
        this.render()
      }
    }

    async sync(repoId, options) {
      const repo = this._repo(repoId)
      if (!repo || repo.syncing || repo.refreshing || repo.committing || repo.checkingOut) return
      repo.syncing = true
      repo.notice = null
      this.render()
      try {
        const patch = await this._invoke('onSync', repo, this, options || {})
        if (patch && typeof patch === 'object') Object.assign(repo, patch)
        if (!repo.notice) {
          repo.notice = { type: 'success', text: 'Synchronized changes with upstream' }
        }
        this._invoke('onStatus', repo.notice.text)
      } catch (error) {
        repo.notice = { type: 'error', text: 'Synchronization failed: ' + errorMessage(error) }
        this._invoke('onStatus', repo.notice.text)
      } finally {
        repo.syncing = false
        this.render()
      }
    }

    _syncLike(repoId, label, detail) {
      this._invoke('onStatus', label + ' (demo)' + (detail ? ': ' + detail : ''))
    }

    async _commitThen(repoId, postCommand) {
      await this.commit(repoId, 'smart')
      const repo = this._repo(repoId)
      if (repo && !repo.notice) {
        if (postCommand === 'push') this._invoke('onStatus', 'Pushed changes (demo)')
        if (postCommand === 'sync') await this.sync(repoId)
      }
    }

    async commit(repoId, mode) {
      const repo = this._repo(repoId)
      if (!repo || repo.committing) return
      let effectiveMode = mode || 'all'
      if (effectiveMode === 'smart') {
        effectiveMode = (repo.staged || []).length > 0 ? 'staged' : 'all'
      }
      if (effectiveMode === 'staged' && !(repo.staged || []).length) {
        repo.validation = { type: 'warning', text: 'No staged changes to commit' }
        this.render()
        return
      }
      if (effectiveMode !== 'staged' && !this._hasChangesToCommit(repo)) {
        repo.validation = { type: 'warning', text: 'No changes to commit' }
        this.render()
        return
      }
      if (!String(repo.message || '').trim()) {
        repo.validation = { type: 'warning', text: 'Please provide a commit message' }
        this.render()
        return
      }
      repo.validation = null
      repo.committing = true
      this.render()
      try {
        const patch = await this._invoke('onCommit', repo, effectiveMode, this)
        if (patch && typeof patch === 'object') Object.assign(repo, patch)
      } catch (error) {
        repo.notice = { type: 'error', text: 'Commit failed: ' + errorMessage(error) }
      } finally {
        repo.committing = false
        this.render()
      }
    }

    generateMessage(repoId) {
      const repo = this._repo(repoId)
      if (!repo || repo.committing) return
      const generated = this._invoke('onGenerateMessage', repo, this)
      if (typeof generated === 'string' && generated) repo.message = generated
      else if (!repo.message) repo.message = 'chore: update ' + repo.name
      repo.validation = null
      this.render()
      this._focusCommitInput(repo)
    }

    _focusCommitInput(repo) {
      const index = this.rows.findIndex((row) => row.type === 'input' && row.repo === repo)
      if (index < 0) return
      const row = this.list.getRowElement(index)
      const textarea = row && row.querySelector && row.querySelector('.scm-commit-textarea')
      if (textarea) {
        focusSafely(textarea)
        if (typeof textarea.setSelectionRange === 'function') {
          const end = textarea.value.length
          textarea.setSelectionRange(end, end)
        }
        const editor = textarea.closest && textarea.closest('.scm-editor')
        if (editor) editor.classList.add('synthetic-focus')
      }
    }

    // ------------------------------------------------------------------
    // File operations (stage / unstage / discard)
    // ------------------------------------------------------------------
    _findFileItem(repo, groupId, path) {
      const groups = this._groupsFor(repo)
      const group = groups.find((g) => g.id === groupId)
      if (!group) return null
      const items = group.items
      if (path == null) return null
      const collect = (list, predicate) => {
        for (const item of list) {
          if (predicate(item)) return item
        }
        return null
      }
      return collect(items, (item) => item.path === path || String(item.path).startsWith(path + '/'))
    }

    _collectPaths(repo, groupId, path) {
      const group = this._groupsFor(repo).find((g) => g.id === groupId)
      if (!group) return []
      return group.items.filter((item) => item.path === path || String(item.path).startsWith(path + '/'))
    }

    stage(repoId, path, groupId) {
      const repo = this._repo(repoId)
      if (!repo) return
      const sourceId =
        groupId ||
        ((repo.changes || []).some((item) => item.path === path || item.path.startsWith(path + '/'))
          ? WORKING_GROUP_ID
          : UNTRACKED_GROUP_ID)
      const source = this._groupsFor(repo).find((g) => g.id === sourceId)
      if (!source) return
      const targets = source.items.filter((item) => item.path === path || String(item.path).startsWith(path + '/'))
      if (!targets.length) return
      repo.staged = repo.staged || []
      for (const item of targets) {
        source.items.splice(source.items.indexOf(item), 1)
        const stagedStatus = item.status === 'U' ? 'A' : item.status
        repo.staged.push(Object.assign({}, item, { status: stagedStatus, originalStatus: item.originalStatus || item.status }))
      }
      this._invoke('onStage', repo, targets, sourceId)
      this._invoke('onStatus', 'Staged ' + path)
      this.render()
    }

    stageAll(repoId, groupId) {
      const repo = this._repo(repoId)
      if (!repo) return
      const source = this._groupsFor(repo).find((g) => g.id === groupId)
      if (!source || !source.items.length) return
      const targets = source.items.slice()
      repo.staged = repo.staged || []
      for (const item of targets) {
        const stagedStatus = item.status === 'U' ? 'A' : item.status
        repo.staged.push(Object.assign({}, item, { status: stagedStatus, originalStatus: item.originalStatus || item.status }))
      }
      source.items.length = 0
      this._invoke('onStage', repo, targets, groupId)
      this._invoke('onStatus', 'Staged all changes')
      this.render()
    }

    unstage(repoId, path) {
      const repo = this._repo(repoId)
      if (!repo) return
      const staged = repo.staged || []
      const targets = staged.filter((item) => item.path === path || String(item.path).startsWith(path + '/'))
      if (!targets.length) return
      repo.changes = repo.changes || []
      repo.untracked = repo.untracked || []
      for (const item of targets) {
        staged.splice(staged.indexOf(item), 1)
        const restored = Object.assign({}, item, { status: item.originalStatus || item.status })
        delete restored.originalStatus
        if (restored.status === 'U') repo.untracked.push(restored)
        else repo.changes.push(restored)
      }
      // Keep the conventional order (Changes before staged untracked).
      this._invoke('onUnstage', repo, targets)
      this._invoke('onStatus', 'Unstaged ' + path)
      this.render()
    }

    unstageAll(repoId) {
      const repo = this._repo(repoId)
      if (!repo) return
      const staged = repo.staged || []
      if (!staged.length) return
      const targets = staged.slice()
      repo.staged = []
      repo.changes = repo.changes || []
      repo.untracked = repo.untracked || []
      for (const item of targets) {
        const restored = Object.assign({}, item, { status: item.originalStatus || item.status })
        delete restored.originalStatus
        if (restored.status === 'U') repo.untracked.push(restored)
        else repo.changes.push(restored)
      }
      this._invoke('onUnstage', repo, targets)
      this._invoke('onStatus', 'Unstaged all changes')
      this.render()
    }

    discard(repoId, path, groupId) {
      const repo = this._repo(repoId)
      if (!repo) return
      const sourceId = groupId || ((repo.changes || []).some((item) => item.path === path) ? WORKING_GROUP_ID : UNTRACKED_GROUP_ID)
      const source = this._groupsFor(repo).find((g) => g.id === sourceId)
      if (!source) return
      const targets = source.items.filter((item) => item.path === path || String(item.path).startsWith(path + '/'))
      for (const item of targets) source.items.splice(source.items.indexOf(item), 1)
      this._invoke('onDiscard', repo, targets, sourceId)
      this._invoke('onStatus', 'Discarded changes in ' + path)
      this.render()
    }

    discardAll(repoId, groupId) {
      const repo = this._repo(repoId)
      if (!repo) return
      const group = this._groupsFor(repo).find((g) => g.id === groupId)
      if (!group || !group.items.length) return
      const targets = group.items.slice()
      group.items.length = 0
      this._invoke('onDiscard', repo, targets, groupId)
      this._invoke('onStatus', 'Discarded all changes')
      this.render()
    }

    collapseAll() {
      for (const repo of this.state.repos) repo.expanded = false
      this.render()
    }

    expandAll() {
      for (const repo of this.state.repos) repo.expanded = true
      this.render()
    }

    // ------------------------------------------------------------------
    // Interaction handlers
    // ------------------------------------------------------------------
    _toggleCollapse(data) {
      if (data.type === 'repo') {
        data.repo.expanded = data.repo.expanded === false
      } else if (data.type === 'group') {
        data.repo.collapsedGroups = data.repo.collapsedGroups || {}
        data.repo.collapsedGroups[data.group.id] = !data.collapsed
      } else if (data.type === 'folder') {
        data.repo.collapsedFolders = data.repo.collapsedFolders || {}
        const key = data.repo.id + ':' + data.folderKey
        data.repo.collapsedFolders[key] = !data.collapsed
      } else {
        return
      }
      this.render()
    }

    _selectRow(data) {
      this._selectedKey = data.key
      const index = this.rows.indexOf(data)
      if (index >= 0) {
        this.list.setSelection([index])
        this.list.setFocused(index)
      }
      focusSafely(this.list.domNode)
      this._invoke('onSelect', data)
    }

    _handleRowClick(index, event, data) {
      if (!data) return
      if (data.type === 'repo') {
        data.repo.expanded = data.repo.expanded === false
        this.render()
      } else if (data.type === 'group') {
        this._toggleCollapse(data)
      } else if (data.type === 'folder') {
        this._selectRow(data)
      } else if (data.type === 'file') {
        this._selectRow(data)
        this._invoke('onOpenFile', data.repo, data.node.item, data)
      }
    }

    _handleRowContextMenu(index, event, data) {
      if (!data) return
      if (data.type === 'file' || data.type === 'folder' || data.type === 'group') {
        stop(event)
        this._contextMenuForRow(data.repo, data, event)
      }
    }

    _handleTreeKeyDown(event) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End' && event.key !== 'Enter' && event.key !== ' ') {
        return
      }
      const selectable = this.rows.map((row, index) => ({ row, index })).filter(({ row }) =>
        row.type === 'repo' || row.type === 'group' || row.type === 'folder' || row.type === 'file'
      )
      if (!selectable.length) return
      const currentRowIndex = this._selectedKey ? this.rows.findIndex((row) => row.key === this._selectedKey) : -1
      let current = selectable.findIndex((entry) => entry.index === currentRowIndex)
      if (event.key === 'ArrowDown') {
        stop(event)
        current = current < 0 ? 0 : (current + 1) % selectable.length
        const target = selectable[current]
        this._selectedKey = target.row.key
        this.list.setSelection([target.index])
        this.list.setFocused(target.index)
        this.list.scrollToIndex(target.index)
      } else if (event.key === 'ArrowUp') {
        stop(event)
        current = current < 0 ? selectable.length - 1 : (current - 1 + selectable.length) % selectable.length
        const target = selectable[current]
        this._selectedKey = target.row.key
        this.list.setSelection([target.index])
        this.list.setFocused(target.index)
        this.list.scrollToIndex(target.index)
      } else if (event.key === 'Home') {
        stop(event)
        const target = selectable[0]
        this._selectedKey = target.row.key
        this.list.setSelection([target.index])
        this.list.setFocused(target.index)
        this.list.scrollToIndex(target.index)
      } else if (event.key === 'End') {
        stop(event)
        const target = selectable[selectable.length - 1]
        this._selectedKey = target.row.key
        this.list.setSelection([target.index])
        this.list.setFocused(target.index)
        this.list.scrollToIndex(target.index)
      } else if (event.key === 'Enter' || event.key === ' ') {
        if (currentRowIndex < 0) return
        const data = this.rows[currentRowIndex]
        if (!data) return
        stop(event)
        if (data.type === 'file') this._invoke('onOpenFile', data.repo, data.node.item, data)
        else if (data.type === 'folder') this._toggleCollapse(data)
        else this._toggleCollapse(data)
      }
    }

    focus() {
      focusSafely(this.list.domNode)
    }

    dispose() {
      this.disposed = true
      if (this._menu) {
        const menu = this._menu
        this._menu = null
        menu.close()
      }
      this.progressBar.dispose()
      this.list.dispose()
      this.root.remove()
    }
  }

  UI.scm = {
    ScmView,
    buildFileTree,
    compareFileNames,
    fileIconFor,
    statusLabel,
    STATUS_LABELS,
    GROUPS: {
      MERGE: MERGE_GROUP_ID,
      INDEX: INDEX_GROUP_ID,
      WORKING: WORKING_GROUP_ID,
      UNTRACKED: UNTRACKED_GROUP_ID
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
