Feature: Approve the exact application package and retain its audit receipt

  @BR-APP-010
  Scenario: Explicitly approve a current PDF for the exact offer
    Given the owner has a draft and a current approved resume PDF for that offer version
    When the owner explicitly approves its exact version and digest
    Then the application is ready for approval with an immutable audit receipt
    And the application has not been submitted

  @BR-APP-010
  Scenario: Refuse packages with stale or mismatched evidence
    Given a draft for a pinned offer
    Then absent consent, another offer, another digest or a stale resume cannot record an approval

  @BR-APP-010 @BR-PRO-006
  Scenario: Preserve approval history after a resume is regenerated
    Given a receipt for the original PDF
    When the owner explicitly approves the regenerated PDF
    Then the owner can read both receipts with their original references
    And replaying the original request reads its receipt without creating a new approval

  @BR-APP-010 @BR-ACC-002
  Scenario: Protect application approvals by account, tenant and scope
    Given the owner has an approval receipt
    Then another account or tenant cannot approve the application or read its approval
    And a read-only account cannot create an approval
