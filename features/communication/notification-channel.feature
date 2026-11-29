Feature: Consume recommendations for owned notification history and routing
  # Executed via Communication and the Matching HTTP contract by npm run test:notification-channel.
  @BR-ACC-002 @BR-COM-008 @BR-COM-009 @BR-COM-011
  Scenario: Matching recommendations produce one owned notice with reason and offer link
    Given the owned recommendation outbox contains a repeated event
    When Communication synchronizes the outbox
    Then the account sees one notification per qualifying event with the pinned offer link
    And the cursor only advances for validated owned events

  @BR-ACC-002 @BR-COM-014
  Scenario: A verified private Telegram start permits one signed-in confirmation
    Given the person started the bot in a private chat
    When they explicitly confirm the issued code while signed in
    Then the association belongs to that account and the code cannot be reused
    And an expired code cannot be revived by repeating the bot update

  @BR-COM-008 @BR-COM-010 @BR-COM-012 @BR-COM-014 @BR-COM-015 @BR-COM-017
  Scenario: A due digest exposes one minimized request while consent and linkage remain active
    Given an opted-in account linked its Telegram chat and configured a digest
    When two recommendations become due after the quiet window
    Then the trusted consumer sees one minimized delivery request
    And disabling Telegram or revoking the link prevents dispatch without deleting history

  @BR-ACC-002 @BR-COM-012 @BR-COM-013 @BR-COM-018
  Scenario: A recommendation permits one claim and preserves its recorded outcome in-app
    Given an opted-in person with a verified Telegram chat has due recommendations
    When the relay claims each request and reports successful, failed, ambiguous and rate-limited attempts
    Then no other account or overlapping relay attempt receives a send grant
    And a retry is allowed only after the reported limit while consent and association are still active
    And three rate-limited attempts stop further sends
    And the result stays visible with the original reason and CareerOS link
