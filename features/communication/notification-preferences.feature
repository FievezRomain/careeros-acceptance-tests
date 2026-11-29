Feature: Manage private notification preferences and routing
  # Executed through the Communication HTTP API by npm run test:notification-preferences.
  @BR-ACC-002 @BR-ACC-005 @BR-COM-007 @BR-COM-012
  Scenario: Channel choices and category choices are independent and owned
    Given a person's in-app notifications are enabled by default
    When the person opts in to Telegram and disables application update notifications
    Then only the disabled category is suppressed
    And revoking a channel removes it from pending plans while preserving prior messages
    And another account or tenant cannot read the person's plan

  @BR-COM-009
  Scenario: Equivalent notifications group safely when events arrive out of order
    Given an eligible lifecycle event already has a plan
    When an equivalent event with a close occurrence time arrives later
    Then it references the existing plan
    And an identical replay keeps its original result

  @BR-COM-010 @BR-COM-017
  Scenario: Quiet hours defer a daily digest to the next allowed local time
    Given quiet hours cross midnight and the local digest time falls inside them
    When two distinct eligible notifications are planned in the same window
    Then they share one digest group at the end of quiet hours
