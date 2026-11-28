Feature: Prepare and preview immutable message drafts

  @BR-COM-016 @BR-COM-001
  Scenario: Preview the exact text and intended destinations
    When the owner creates a draft with a channel, recipients and message text
    Then the preview identifies the exact version, message and content digest
    And the message is in draft state

  @BR-COM-016
  Scenario: Revise a draft without changing an earlier preview
    Given a first draft version
    When the owner revises its channel, recipient and text
    Then a new immutable preview is available
    And the first preview remains unchanged
    And a stale base version cannot overwrite the current draft

  @BR-COM-016
  Scenario: Replay a draft command safely
    Given a draft created with an idempotency key
    Then the same effective request replays the original preview
    And a changed request cannot reuse the bound key

  @BR-COM-016 @BR-ACC-002
  Scenario: Enforce account, tenant and scope boundaries
    Given an owned draft preview
    Then other accounts and tenants cannot read or revise it
    And a read-only session can preview its own draft
